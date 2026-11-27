/* ============================================================================
   FREN PRO — WORKSPACE RBAC, OFFLINE SYNC QUEUE & CONFLICT MANAGER
   (js/sync-manager.js)
   - Status sinkronisasi eksplisit: local_only | pending_sync | synced | sync_failed | conflict
   - Urutan sync aman: (1) Flush pending queue -> (2) Pull -> (3) Merge aman
   - Tidak pernah menimpa data lokal pending/failed/conflict saat pull
   - Optimistic locking via client_base_version + deteksi Postgres 40001 CONFLICT
   - Tidak ada empty catch yang menyembunyikan kegagalan sinkronisasi
   ============================================================================ */
(function (global) {
    'use strict';

    const STORAGE_KEY_SYNC_QUEUE = 'frenpro_sync_queue_v1';
    const STORAGE_KEY_SYNC_CONFLICTS = 'frenpro_sync_conflicts_v1';

    const SYNC_STATUS = {
        LOCAL_ONLY: 'local_only',
        PENDING: 'pending_sync',
        SYNCED: 'synced',
        FAILED: 'sync_failed',
        CONFLICT: 'conflict'
    };

    const STRICT_VERSION_TABLES = new Set([
        'accounts', 'categories', 'invoice_payments', 'transactions', 'budgets'
    ]);

    function safeJsonParse(raw, fallback) {
        try {
            return raw ? JSON.parse(raw) : fallback;
        } catch (err) {
            return fallback;
        }
    }

    function clone(obj) {
        return obj == null ? obj : JSON.parse(JSON.stringify(obj));
    }

    function createSyncManager(options) {
        const opts = options || {};
        const storage = opts.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
        const onStateChange = typeof opts.onStateChange === 'function' ? opts.onStateChange : function () {};
        const onConflict = typeof opts.onConflict === 'function' ? opts.onConflict : function () {};
        const onAccessRevoked = typeof opts.onAccessRevoked === 'function' ? opts.onAccessRevoked : function () {};

        let queue = [];
        let conflicts = [];
        let isFlushing = false;
        let lastSyncAt = null;
        let lastError = null;

        // Active Shared Workspace & RBAC State
        let workspace = null;      // { id, name, owner_id, max_members }
        let membership = null;     // { id, workspace_id, user_id, role, status, display_name, email }
        let members = [];

        function loadPersisted() {
            if (!storage) return;
            try {
                const rawQ = storage.getItem(STORAGE_KEY_SYNC_QUEUE);
                const parsedQ = safeJsonParse(rawQ, []);
                queue = Array.isArray(parsedQ) ? parsedQ : [];
            } catch (err) {
                lastError = 'Gagal membaca antrean lokal: ' + (err && err.message ? err.message : String(err));
                queue = [];
            }
            try {
                const rawC = storage.getItem(STORAGE_KEY_SYNC_CONFLICTS);
                const parsedC = safeJsonParse(rawC, []);
                conflicts = Array.isArray(parsedC) ? parsedC : [];
            } catch (err) {
                conflicts = [];
            }
        }

        function savePersisted() {
            if (!storage) return;
            try {
                storage.setItem(STORAGE_KEY_SYNC_QUEUE, JSON.stringify(queue));
                storage.setItem(STORAGE_KEY_SYNC_CONFLICTS, JSON.stringify(conflicts));
            } catch (err) {
                lastError = 'Gagal menyimpan antrean lokal: ' + (err && err.message ? err.message : String(err));
            }
        }

        function emitState() {
            onStateChange(getStatusSummary());
        }

        /* -------------------------------------------------------------------
           RBAC & SHARED WORKSPACE HELPERS
           ------------------------------------------------------------------- */
        function setWorkspaceContext(ws, mem, allMembers) {
            workspace = ws || null;
            membership = mem || null;
            members = Array.isArray(allMembers) ? allMembers : [];
            if (membership && membership.status === 'revoked') {
                onAccessRevoked(membership);
            }
            emitState();
        }

        function getRole() {
            if (!membership || membership.status !== 'active') return null;
            return membership.role || null;
        }

        function isOwner() { return getRole() === 'owner'; }
        function canManage() { const r = getRole(); return r === 'owner' || r === 'admin'; }
        function canWrite() { const r = getRole(); return r === 'owner' || r === 'admin' || r === 'member'; }
        function canVoidPayment() { return canManage(); }
        function canEditOwned(record, userId) {
            if (canManage()) return true;
            if (getRole() !== 'member') return false;
            const creator = record && (record.createdBy || record.created_by);
            return Boolean(userId && creator && creator === userId);
        }
        function canDeleteOwned(record, userId) {
            return canEditOwned(record, userId);
        }

        /* -------------------------------------------------------------------
           OFFLINE SYNC QUEUE (IDEMPOTENT + COALESCE)
           ------------------------------------------------------------------- */
        function enqueue(entry) {
            if (!entry || !entry.table || !entry.recordId || !entry.op) {
                throw new Error('Enqueue membutuhkan table, recordId, dan op');
            }
            const op = entry.op; // 'insert' | 'update' | 'delete'
            const nowISO = new Date().toISOString();
            const idx = queue.findIndex((q) => q.table === entry.table && q.recordId === entry.recordId);

            if (idx >= 0) {
                const existing = queue[idx];
                // Insert diikuti Delete sebelum pernah sync -> cukup batalkan antrean
                if (existing.op === 'insert' && op === 'delete') {
                    queue.splice(idx, 1);
                    savePersisted();
                    emitState();
                    return null;
                }
                // Insert diikuti Update sebelum pernah sync -> tetap Insert dengan payload terbaru
                if (existing.op === 'insert' && op === 'update') {
                    existing.payload = Object.assign({}, existing.payload || {}, clone(entry.payload || {}));
                    existing.status = SYNC_STATUS.PENDING;
                    existing.updatedAt = nowISO;
                    existing.lastError = null;
                    savePersisted();
                    emitState();
                    return existing;
                }
                // Update diikuti Update -> pertahankan baseVersion paling awal!
                if (existing.op === 'update' && op === 'update') {
                    existing.payload = Object.assign({}, existing.payload || {}, clone(entry.payload || {}));
                    existing.status = SYNC_STATUS.PENDING;
                    existing.updatedAt = nowISO;
                    existing.lastError = null;
                    savePersisted();
                    emitState();
                    return existing;
                }
                // Update diikuti Delete -> ubah ke Delete
                existing.op = op;
                existing.payload = clone(entry.payload || {});
                existing.status = SYNC_STATUS.PENDING;
                existing.updatedAt = nowISO;
                existing.lastError = null;
                savePersisted();
                emitState();
                return existing;
            }

            const item = {
                queueId: 'sq_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7),
                table: entry.table,
                recordId: entry.recordId,
                op,
                baseVersion: entry.baseVersion != null ? Number(entry.baseVersion) : null,
                payload: clone(entry.payload || {}),
                status: SYNC_STATUS.PENDING,
                retryCount: 0,
                lastError: null,
                createdAt: nowISO,
                updatedAt: nowISO
            };
            queue.push(item);
            savePersisted();
            emitState();
            return item;
        }

        function getPendingIdsForTable(table) {
            const set = new Set();
            queue.forEach((q) => {
                if (q.table === table) set.add(q.recordId);
            });
            conflicts.forEach((c) => {
                if (c.table === table) set.add(c.recordId);
            });
            return set;
        }

        /**
         * Merge hasil pull dari Supabase secara aman:
         * Record lokal yang masih ada di pending queue / conflict TIDAK PERNAH ditimpa!
         */
        function safeMergeRemoteList(table, localList, remoteList, idGetter) {
            const getId = idGetter || ((r) => r && r.id);
            const protectedIds = getPendingIdsForTable(table);
            const deletedLocalIds = new Set(
                queue.filter((q) => q.table === table && q.op === 'delete').map((q) => q.recordId)
            );

            const localMap = new Map();
            (localList || []).forEach((item) => {
                const id = getId(item);
                if (id) localMap.set(id, item);
            });

            const merged = [];
            const seen = new Set();

            (remoteList || []).forEach((remoteItem) => {
                const id = getId(remoteItem);
                if (!id) return;
                if (deletedLocalIds.has(id)) return; // Pending delete lokal belum flush -> jangan tampilkan lagi
                seen.add(id);
                if (protectedIds.has(id) && localMap.has(id)) {
                    merged.push(localMap.get(id));
                } else {
                    merged.push(remoteItem);
                }
            });

            // Pertahankan record baru lokal yang belum terkirim ke server
            (localList || []).forEach((localItem) => {
                const id = getId(localItem);
                if (!id || seen.has(id) || deletedLocalIds.has(id)) return;
                if (protectedIds.has(id)) {
                    merged.unshift(localItem);
                }
            });

            return merged;
        }

        /**
         * Eksekusi antrean pending ke Supabase secara berurutan (FIFO) dengan deteksi konflik 40001.
         */
        async function flushQueue(supabaseClient) {
            if (isFlushing) return { skipped: true, flushed: 0, failed: 0, conflicts: 0 };
            if (!supabaseClient) {
                return { skipped: true, reason: 'no_client', flushed: 0, failed: 0, conflicts: 0 };
            }

            isFlushing = true;
            let flushed = 0;
            let failed = 0;
            let conflictCount = 0;
            const remaining = [];

            try {
                for (let i = 0; i < queue.length; i++) {
                    const item = queue[i];
                    if (item.status === SYNC_STATUS.CONFLICT) {
                        remaining.push(item);
                        continue;
                    }

                    try {
                        let res;
                        if (item.op === 'insert') {
                            res = await supabaseClient
                                .from(item.table)
                                .upsert(item.payload, { onConflict: 'id', ignoreDuplicates: true })
                                .select();
                        } else if (item.op === 'update') {
                            const updatePayload = Object.assign({}, item.payload);
                            if (item.baseVersion != null) {
                                updatePayload.client_base_version = item.baseVersion;
                            } else if (STRICT_VERSION_TABLES.has(item.table)) {
                                updatePayload.client_base_version = Number(updatePayload.version) || 1;
                            }
                            let query = supabaseClient
                                .from(item.table)
                                .update(updatePayload)
                                .eq('id', item.recordId);
                            if (item.baseVersion != null) {
                                query = query.eq('version', item.baseVersion);
                            }
                            res = await query.select();
                        } else if (item.op === 'delete') {
                            res = await supabaseClient
                                .from(item.table)
                                .delete()
                                .eq('id', item.recordId);
                        }

                        if (res && res.error) {
                            const errCode = String(res.error.code || '');
                            const errMsg = String(res.error.message || 'Unknown sync error');
                            if (errCode === '40001' || errMsg.indexOf('CONFLICT:') === 0) {
                                await recordConflict(supabaseClient, item, errMsg);
                                conflictCount++;
                                continue;
                            }
                            item.status = SYNC_STATUS.FAILED;
                            item.retryCount = (item.retryCount || 0) + 1;
                            item.lastError = `${errCode ? '[' + errCode + '] ' : ''}${errMsg}`;
                            item.updatedAt = new Date().toISOString();
                            lastError = item.lastError;
                            failed++;
                            remaining.push(item);
                            continue;
                        }

                        // Deteksi konflik kondisional (.eq('version', baseVersion) -> 0 baris terupdate)
                        if (item.op === 'update' && item.baseVersion != null && Array.isArray(res && res.data) && res.data.length === 0) {
                            await recordConflict(supabaseClient, item, 'CONFLICT: Versi data di server sudah berubah');
                            conflictCount++;
                            continue;
                        }

                        flushed++;
                    } catch (networkErr) {
                        item.status = SYNC_STATUS.FAILED;
                        item.retryCount = (item.retryCount || 0) + 1;
                        item.lastError = networkErr && networkErr.message ? networkErr.message : String(networkErr);
                        item.updatedAt = new Date().toISOString();
                        lastError = item.lastError;
                        failed++;
                        remaining.push(item);
                    }
                }

                queue = remaining;
                if (failed === 0 && conflictCount === 0) {
                    lastSyncAt = new Date().toISOString();
                    lastError = null;
                }
                savePersisted();
            } finally {
                isFlushing = false;
                emitState();
            }

            return { flushed, failed, conflicts: conflictCount };
        }

        async function recordConflict(supabaseClient, item, message) {
            let serverData = null;
            try {
                const srv = await supabaseClient.from(item.table).select('*').eq('id', item.recordId).maybeSingle();
                if (srv && !srv.error) serverData = srv.data || null;
            } catch (err) {
                serverData = null;
            }

            const conflictObj = {
                conflictId: 'cnf_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
                table: item.table,
                recordId: item.recordId,
                baseVersion: item.baseVersion,
                localPayload: clone(item.payload),
                serverData,
                message,
                detectedAt: new Date().toISOString()
            };

            conflicts = conflicts.filter((c) => !(c.table === item.table && c.recordId === item.recordId));
            conflicts.push(conflictObj);
            savePersisted();
            onConflict(conflictObj);
        }

        /**
         * Resolusi konflik eksplisit oleh pengguna:
         * - 'use_server': buang perubahan lokal, terima versi terbaru server
         * - 'force_local': re-enqueue perubahan lokal dengan baseVersion = serverData.version
         */
        function resolveConflict(conflictId, strategy) {
            const idx = conflicts.findIndex((c) => c.conflictId === conflictId);
            if (idx < 0) return null;
            const c = conflicts.splice(idx, 1)[0];

            if (strategy === 'force_local' && c.serverData && c.serverData.version != null) {
                const nextPayload = Object.assign({}, c.localPayload, { version: c.serverData.version });
                enqueue({
                    table: c.table,
                    recordId: c.recordId,
                    op: 'update',
                    baseVersion: Number(c.serverData.version),
                    payload: nextPayload
                });
            }
            savePersisted();
            emitState();
            return c;
        }

        function getStatusSummary() {
            const pendingCount = queue.filter((q) => q.status === SYNC_STATUS.PENDING).length;
            const failedCount = queue.filter((q) => q.status === SYNC_STATUS.FAILED).length;
            const conflictCount = conflicts.length;

            let overall = SYNC_STATUS.SYNCED;
            if (!workspace) overall = SYNC_STATUS.LOCAL_ONLY;
            else if (conflictCount > 0) overall = SYNC_STATUS.CONFLICT;
            else if (failedCount > 0) overall = SYNC_STATUS.FAILED;
            else if (pendingCount > 0) overall = SYNC_STATUS.PENDING;

            return {
                overall,
                pendingCount,
                failedCount,
                conflictCount,
                isFlushing,
                lastSyncAt,
                lastError,
                workspace,
                membership,
                members
            };
        }

        function clearAll() {
            queue = [];
            conflicts = [];
            lastError = null;
            savePersisted();
            emitState();
        }

        loadPersisted();

        return {
            SYNC_STATUS,
            setWorkspaceContext,
            getWorkspace: () => workspace,
            getMembership: () => membership,
            getMembers: () => members.slice(),
            getRole,
            isOwner,
            canManage,
            canWrite,
            canVoidPayment,
            canEditOwned,
            canDeleteOwned,
            enqueue,
            flushQueue,
            safeMergeRemoteList,
            getQueue: () => clone(queue),
            getConflicts: () => clone(conflicts),
            resolveConflict,
            getStatusSummary,
            clearAll
        };
    }

    global.FrenProSync = {
        SYNC_STATUS,
        STORAGE_KEY_SYNC_QUEUE,
        STORAGE_KEY_SYNC_CONFLICTS,
        createSyncManager
    };
})(typeof window !== 'undefined' ? window : globalThis);
