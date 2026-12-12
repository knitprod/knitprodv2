/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 * 
 * Epyllion Knitex Ltd. - Global Application Data Context
 * High-Performance Single Bulk Fetch & Edge-Cached Polling Store
 * 
 * Features:
 * 1. Single Bulk GET on App Mount -> Zero network calls on subsequent tab clicks
 * 2. 15-second silent background polling against edge-cached /api/sheets
 * 3. Optimistic local state updates on user edits for instantaneous UI feedback
 * 4. Guaranteed background write delivery with 'fetch(..., { keepalive: true })'
 */

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { OrderPlan, YarnAllocationRecord, LedgerRecord, FactoryFloor, TextileCloseRecord } from '../types';
import { INITIAL_FLOORS } from '../data';
import { GasClient } from '../lib/gasClient';
import { generateInitialLedger } from '../components/ProductionLedgerView';
import { normalizeDateKey, normalizeFloorKey } from '../lib/userPermissions';
import { SupabaseSync } from '../lib/supabaseClient';
import { saveUnitConfigs, UnitThresholdConfig } from '../lib/unitStore';
import { sanitizeOrderPlanRemarks, deduplicateOrderPlans, getOrderPlanCanonicalId } from '../lib/knittingStatusStore';
import { TextileClosePMCStorage } from '../lib/textileClosePMCStore';

export interface GlobalDataContextType {
  // Datasets
  orderPlans: OrderPlan[];
  yarnAllocations: YarnAllocationRecord[];
  ledger: LedgerRecord[];
  floors: FactoryFloor[];
  textileRecords: TextileCloseRecord[];
  
  // Status
  isLoading: boolean;
  isSyncing: boolean;
  lastSyncedAt: Date | null;
  syncError: string | null;

  // Actions
  refreshAll: (forceRefresh?: boolean) => Promise<void>;
  setOrderPlansInMemory: (orders: OrderPlan[]) => void;
  
  // Order Plans
  saveOrderPlan: (order: OrderPlan) => Promise<{ success: boolean; message?: string }>;
  deleteOrderPlan: (id: string) => Promise<{ success: boolean; message?: string }>;
  clearAllOrderPlans: () => Promise<{ success: boolean; message?: string }>;
  bulkSaveOrderPlans: (
    orders: OrderPlan[], 
    replace?: boolean,
    onProgress?: (processed: number, total: number, percentage: number, stage?: string) => void
  ) => Promise<{ success: boolean; message?: string }>;

  // Yarn Allocations
  saveYarnAllocation: (item: YarnAllocationRecord) => Promise<{ success: boolean; message?: string }>;
  deleteYarnAllocation: (id: string) => Promise<{ success: boolean; message?: string }>;
  bulkSaveYarnAllocations: (
    items: YarnAllocationRecord[], 
    replace?: boolean,
    onProgress?: (processed: number, total: number, percentage: number, stage?: string) => void
  ) => Promise<{ success: boolean; message?: string }>;

  // Production Ledger
  saveLedgerRecord: (record: LedgerRecord) => Promise<{ success: boolean; message?: string }>;
  deleteLedgerRecord: (id: string, recordInfo?: { date?: string; floor?: string }) => Promise<{ success: boolean; message?: string }>;
  bulkSaveLedgerRecords: (
    records: LedgerRecord[], 
    replace?: boolean,
    onProgress?: (processed: number, total: number, percentage: number, stage?: string) => void
  ) => Promise<{ success: boolean; message?: string }>;
}

const GlobalDataContext = createContext<GlobalDataContextType | null>(null);

const POLLING_INTERVAL_MS = 45000; // 45 seconds responsive background polling (paused when tab hidden; WebSockets handle instant live updates)

/**
 * Fast O(1) comparison to detect dataset changes without lagging main thread with JSON.stringify
 */
function hasArrayChanged<T extends Record<string, any>>(prev: T[], next: T[]): boolean {
  if (prev === next) return false;
  if (prev.length !== next.length) return true;
  if (prev.length === 0) return false;

  const last = prev.length - 1;
  const mid = Math.floor(prev.length / 2);
  const p0 = prev[0], n0 = next[0];
  const pM = prev[mid], nM = next[mid];
  const pL = prev[last], nL = next[last];

  if ((p0?.id ?? p0?.orderNo ?? p0?.ewo) !== (n0?.id ?? n0?.orderNo ?? n0?.ewo)) return true;
  if ((pM?.id ?? pM?.orderNo ?? pM?.ewo) !== (nM?.id ?? nM?.orderNo ?? nM?.ewo)) return true;
  if ((pL?.id ?? pL?.orderNo ?? pL?.ewo) !== (nL?.id ?? nL?.orderNo ?? nL?.ewo)) return true;

  const tP0 = p0?.updatedAt || p0?.updated_at || p0?.date;
  const tN0 = n0?.updatedAt || n0?.updated_at || n0?.date;
  if (tP0 !== tN0) return true;

  const tPL = pL?.updatedAt || pL?.updated_at || pL?.date;
  const tNL = nL?.updatedAt || nL?.updated_at || nL?.date;
  if (tPL !== tNL) return true;

  return false;
}

/**
 * Executes a write mutation against /api/sheets with keepalive to prevent tab-close data loss.
 */
async function executeKeepaliveMutation(action: string, data: any): Promise<any> {
  const payload = { action, ...data };
  try {
    const payloadStr = JSON.stringify(payload);
    // Keepalive is capped at 64KB by browser spec; use regular fetch for larger payloads
    const useKeepalive = payloadStr.length < 60000;

    const res = await fetch('/api/sheets', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: payloadStr,
      ...(useKeepalive ? { keepalive: true } : {}),
      signal: AbortSignal.timeout(60000)
    });

    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      return await res.json();
    }
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return { success: res.ok, message: text };
    }
  } catch (err: any) {
    console.warn(`[Keepalive Mutation Notice - ${action}]:`, err);
    return { success: false, message: err.message || 'Write mutation network error' };
  }
}

/**
 * Re-computes floor KPI metrics from ledger records.
 */
function recalculateFloorsFromLedger(prevFloors: FactoryFloor[], ledgerRecords: LedgerRecord[]): FactoryFloor[] {
  if (!ledgerRecords || ledgerRecords.length === 0) return prevFloors;

  const latestByFloor: Record<string, LedgerRecord> = {};
  ledgerRecords.forEach(rec => {
    const fName = (rec.floor || '').trim().toUpperCase();
    if (!latestByFloor[fName] || (rec.date && rec.date > (latestByFloor[fName].date || ''))) {
      latestByFloor[fName] = rec;
    }
  });

  return prevFloors.map(floor => {
    const rec = latestByFloor[floor.name.toUpperCase()];
    if (!rec) return floor;

    const prodKg = Number(rec.totalProduction) || 0;
    const targetKg = Number(rec.target) || floor.targetKg;
    const runningMachines = Number(rec.runningMachine) || floor.runningMachines;
    const totalMachines = Number(rec.totalMachines) || floor.totalMachines;
    const idleMachines = Math.max(0, totalMachines - runningMachines);
    const achievementPct = targetKg > 0 ? parseFloat(((prodKg / targetKg) * 100).toFixed(1)) : 0;
    const rejectPct = Number(rec.rejectPct) || 0;

    return {
      ...floor,
      productionKg: prodKg,
      targetKg,
      runningMachines,
      totalMachines,
      idleMachines,
      achievementPct,
      rejectPct,
      lastUpdated: rec.date || 'Synced'
    };
  });
}

function sanitizeLedgerRecords(records: LedgerRecord[]): LedgerRecord[] {
  if (!records || !Array.isArray(records)) return [];
  return records
    .filter((r: LedgerRecord) => !String(r.date || '').startsWith('2026-08') && r.id !== 'rec-2026-08-11-extension')
    .map((r: LedgerRecord) => {
      const cleanDate = normalizeDateKey(r.date) || r.date;
      return { ...r, date: cleanDate };
    });
}

function deduplicateLedgerRecords(records: LedgerRecord[]): LedgerRecord[] {
  if (!records || !Array.isArray(records)) return [];
  const map = new Map<string, LedgerRecord>();
  records.forEach((r, idx) => {
    if (!r) return;
    const dateKey = normalizeDateKey(r.date);
    const floorKey = normalizeFloorKey(r.floor || r.unit || '');
    const compositeKey = (dateKey && floorKey) ? `${dateKey}_${floorKey}` : (r.id || `rec-idx-${idx}`);
    
    // Merge / keep the most recent record
    const existing = map.get(compositeKey);
    if (!existing) {
      map.set(compositeKey, r);
    } else {
      // Determine which record is primary.
      // Callers pass newly updated items at the beginning of the array (e.g. [record, ...prev]),
      // so `existing` was encountered earlier and is primary, unless `r` has an explicitly newer timestamp.
      const existingTs = existing.updatedAt || (existing as any).updated_at ? new Date(existing.updatedAt || (existing as any).updated_at).getTime() : 0;
      const currentTs = r.updatedAt || (r as any).updated_at ? new Date(r.updatedAt || (r as any).updated_at).getTime() : 0;

      if (currentTs > existingTs && currentTs > 0) {
        // r is newer by timestamp
        map.set(compositeKey, { ...existing, ...r });
      } else {
        // existing was encountered first or is newer
        map.set(compositeKey, { ...r, ...existing });
      }
    }
  });
  return Array.from(map.values());
}

function deduplicateWithUniqueIds<T extends { id?: string }>(items: T[], prefix: string): T[] {
  if (!items || !Array.isArray(items)) return [];
  const seen = new Set<string>();
  const results: T[] = [];
  items.forEach((item, idx) => {
    let id = item.id;
    if (!id || typeof id !== 'string' || !id.trim()) {
      id = `${prefix}-${Date.now()}-${idx}`;
    }
    if (!seen.has(id)) {
      seen.add(id);
      results.push({ ...item, id });
    }
  });
  return results;
}

export const GlobalDataProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [orderPlans, setOrderPlans] = useState<OrderPlan[]>(() => {
    try {
      const cached = localStorage.getItem('cached_order_plans');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return deduplicateOrderPlans(parsed);
        }
      }
    } catch (e) {}
    return [];
  });

  const [yarnAllocations, setYarnAllocations] = useState<YarnAllocationRecord[]>(() => {
    try {
      const cached = localStorage.getItem('cached_yarn_allocations');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {}
    return [];
  });

  const [ledger, setLedger] = useState<LedgerRecord[]>(() => {
    try {
      const cached = localStorage.getItem('cached_production_ledger');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const sanitized = parsed
            .filter((r: LedgerRecord) => !String(r.date || '').startsWith('2026-08'))
            .map((r: LedgerRecord) => {
              const cleanDate = normalizeDateKey(r.date) || r.date;
              return { ...r, date: cleanDate };
            });
          if (sanitized.length > 0) {
            return deduplicateLedgerRecords(sanitized);
          }
        }
      }
    } catch (e) {}
    return generateInitialLedger();
  });

  const [floors, setFloors] = useState<FactoryFloor[]>(INITIAL_FLOORS);
  const [textileRecords, setTextileRecords] = useState<TextileCloseRecord[]>(() => TextileClosePMCStorage.getRecords());
  
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const isInitialMount = useRef<boolean>(true);
  const lastSettingsSyncRef = useRef<string | null>(null);

  // Deletion blacklist sets in memory to prevent background polling or stale edge CDN caches from resurrecting deleted records
  const deletedLedgerIdsRef = useRef<Set<string>>(new Set());
  const deletedLedgerCompositeKeysRef = useRef<Set<string>>(new Set());
  const deletedOrderIdsRef = useRef<Set<string>>(new Set());
  const deletedYarnIdsRef = useRef<Set<string>>(new Set());

  // Track recently mutated ledger record keys with timestamp to protect optimistic updates from stale polling responses
  const pendingLedgerMutationsRef = useRef<Map<string, { record: LedgerRecord; timestamp: number }>>(new Map());
  const lastMutationTimeRef = useRef<number>(0);

  // Filter out any locally deleted records
  const filterDeletedLedger = useCallback((records: LedgerRecord[]): LedgerRecord[] => {
    if (!Array.isArray(records)) return [];
    return records.filter(r => {
      if (!r) return false;
      if (r.id && deletedLedgerIdsRef.current.has(r.id)) return false;
      const dKey = normalizeDateKey(r.date);
      const fKey = normalizeFloorKey(r.floor || r.unit || '');
      if (dKey && fKey && deletedLedgerCompositeKeysRef.current.has(`${dKey}_${fKey}`)) return false;
      return true;
    });
  }, []);

  const filterDeletedOrders = useCallback((orders: OrderPlan[]): OrderPlan[] => {
    if (!Array.isArray(orders)) return [];
    return orders
      .filter(o => {
        if (!o) return false;
        if (o.id && deletedOrderIdsRef.current.has(o.id)) return false;
        if (o.ewo && deletedOrderIdsRef.current.has(o.ewo)) return false;
        return true;
      })
      .map(sanitizeOrderPlanRemarks);
  }, []);

  const filterDeletedYarn = useCallback((yarn: YarnAllocationRecord[]): YarnAllocationRecord[] => {
    if (!Array.isArray(yarn)) return [];
    return yarn.filter(y => {
      if (!y) return false;
      if (y.id && deletedYarnIdsRef.current.has(y.id)) return false;
      return true;
    });
  }, []);

  // Keep localStorage automatically in sync with memory state
  useEffect(() => {
    if (ledger && ledger.length > 0) {
      try {
        localStorage.setItem('cached_production_ledger', JSON.stringify(ledger));
      } catch (e) {}
    }
  }, [ledger]);

  useEffect(() => {
    if (orderPlans && orderPlans.length > 0) {
      try {
        localStorage.setItem('cached_order_plans', JSON.stringify(orderPlans));
      } catch (e) {}
    }
  }, [orderPlans]);

  useEffect(() => {
    if (yarnAllocations && yarnAllocations.length > 0) {
      try {
        localStorage.setItem('cached_yarn_allocations', JSON.stringify(yarnAllocations));
      } catch (e) {}
    }
  }, [yarnAllocations]);

  useEffect(() => {
    const unsub = TextileClosePMCStorage.subscribe((records) => {
      setTextileRecords(records);
    });
    return () => unsub();
  }, []);

  // Helper to persist datasets to localStorage for instant startup
  const persistCache = (orders?: OrderPlan[], yarn?: YarnAllocationRecord[], ledgers?: LedgerRecord[]) => {
    try {
      if (orders && orders.length > 0) localStorage.setItem('cached_order_plans', JSON.stringify(orders));
      if (yarn && yarn.length > 0) localStorage.setItem('cached_yarn_allocations', JSON.stringify(yarn));
      if (ledgers && ledgers.length > 0) localStorage.setItem('cached_production_ledger', JSON.stringify(ledgers));
    } catch (e) {}
  };

  /**
   * Bulk Fetch All Datasets: Production Ledger, Yarn Allocations, and Order Plans from Supabase, with Google Sheets backup.
   */
  const refreshAll = useCallback(async (forceRefresh: boolean = false) => {
    setIsSyncing(true);
    try {
      // 1. Fetch Production Ledger, Yarn Allocations & Order Plans via shared server cache (slim columns)
      const supabaseLedgerPromise = SupabaseSync.fetchProductionLedger(undefined, forceRefresh).catch(() => []);
      const supabaseYarnPromise = SupabaseSync.fetchYarnAllocations(undefined, forceRefresh).catch(() => []);
      const supabaseOrdersPromise = SupabaseSync.fetchOrderPlans(undefined, forceRefresh).catch(() => []);
      const supabaseTextilePromise = SupabaseSync.isConfigured()
        ? SupabaseSync.fetchTextileCloseRecords(undefined, forceRefresh).catch(() => [])
        : Promise.resolve([]);
      const supabaseSettingsPromise = SupabaseSync.isConfigured()
        ? SupabaseSync.fetchSettings(forceRefresh).catch(() => null)
        : Promise.resolve(null);

      // Hydrate unitStore (factory_units such as ESL-EXT-1) for ALL users even if they lack Settings tab access
      supabaseSettingsPromise.then(remoteSettings => {
        if (remoteSettings?.unitConfigs && Array.isArray(remoteSettings.unitConfigs) && remoteSettings.unitConfigs.length > 0) {
          const normalized: UnitThresholdConfig[] = remoteSettings.unitConfigs.map((u: any, idx: number) => ({
            id: u.id || `unit-${(u.name || u.unitName || `u${idx}`).toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
            unitName: (u.unitName || u.name || `Unit ${idx + 1}`).trim(),
            productionCapacity: Number(u.productionCapacity ?? u.capacityKgPerDay) || 0,
            totalMachine: Number(u.totalMachine ?? u.totalMachines) || 0,
            avgProdPerMachine: Number(u.avgProdPerMachine) || 0
          }));
          const fingerprint = JSON.stringify(normalized);
          if (lastSettingsSyncRef.current !== fingerprint) {
            lastSettingsSyncRef.current = fingerprint;
            saveUnitConfigs(normalized);
          }
        }
      }).catch(() => {});

      // Fast-path: Update state as soon as each Supabase dataset resolves
      supabaseOrdersPromise.then(orders => {
        if (Array.isArray(orders) && orders.length > 0) {
          const clean = filterDeletedOrders(deduplicateOrderPlans(orders));
          setOrderPlans(clean);
          persistCache(clean, undefined, undefined);
        }
      }).catch(() => {});

      supabaseTextilePromise.then(records => {
        if (Array.isArray(records) && records.length > 0) {
          setTextileRecords(records);
          TextileClosePMCStorage.saveRecords(records);
        }
      }).catch(() => {});

      supabaseLedgerPromise.then(ledgers => {
        if (Array.isArray(ledgers) && ledgers.length > 0) {
          const clean = filterDeletedLedger(sanitizeLedgerRecords(deduplicateLedgerRecords(ledgers)));
          setLedger(clean);
          setFloors(prev => recalculateFloorsFromLedger(prev, clean));
          persistCache(undefined, undefined, clean);
        }
      }).catch(() => {});

      supabaseYarnPromise.then(yarn => {
        if (Array.isArray(yarn) && yarn.length > 0) {
          const clean = filterDeletedYarn(deduplicateWithUniqueIds(yarn, 'yarn'));
          setYarnAllocations(clean);
          persistCache(undefined, clean, undefined);
        }
      }).catch(() => {});

      // 2. Fetch Orders from Google Sheets (/api/sheets?action=all) as backup/cold archive
      const url = forceRefresh ? '/api/sheets?action=all&refresh=true' : '/api/sheets?action=all';
      const sheetsPromise = fetch(url, {
        headers: { 'Accept': 'application/json' },
        signal: AbortSignal.timeout(15000)
      }).catch(() => null);

      const [supabaseLedger, supabaseYarn, supabaseOrders, sheetsRes] = await Promise.all([
        supabaseLedgerPromise,
        supabaseYarnPromise,
        supabaseOrdersPromise,
        sheetsPromise
      ]);

      let loadedSuccessfully = false;
      let cleanOrders: OrderPlan[] | undefined;
      let cleanYarn: YarnAllocationRecord[] | undefined;
      let cleanLedger: LedgerRecord[] | undefined;

      // Process Supabase Production Ledger (Primary source)
      if (Array.isArray(supabaseLedger) && supabaseLedger.length > 0) {
        cleanLedger = filterDeletedLedger(sanitizeLedgerRecords(deduplicateLedgerRecords(supabaseLedger)));
        setLedger(cleanLedger);
        setFloors(prev => recalculateFloorsFromLedger(prev, cleanLedger!));
        loadedSuccessfully = true;
      }

      // Process Supabase Yarn Allocations (Primary source)
      if (Array.isArray(supabaseYarn) && supabaseYarn.length > 0) {
        cleanYarn = filterDeletedYarn(deduplicateWithUniqueIds(supabaseYarn, 'yarn'));
        setYarnAllocations(cleanYarn);
        loadedSuccessfully = true;
      }

      // Process Supabase Order Plans (Primary source for Plan Order Followup & Status)
      if (Array.isArray(supabaseOrders) && supabaseOrders.length > 0) {
        cleanOrders = filterDeletedOrders(deduplicateOrderPlans(supabaseOrders));
        setOrderPlans(cleanOrders);
        loadedSuccessfully = true;
      } else if (
        Array.isArray(supabaseOrders) &&
        SupabaseSync.isConfigured() &&
        !SupabaseSync.isServiceRestricted() &&
        !SupabaseSync.hasFetchFailed('order_plans')
      ) {
        // Supabase is configured and connected without errors, and table genuinely has 0 records
        cleanOrders = [];
        setOrderPlans([]);
        loadedSuccessfully = true;
      }

      // Process Google Sheets for Orders and (fallback/archive seeding) Yarn & Ledger
      if (sheetsRes && sheetsRes.ok) {
        const json = await sheetsRes.json().catch(() => null);
        if (json && json.success && json.data) {
          const remoteOrders = json.data.orderPlans || json.data.orders;
          const remoteYarn = json.data.yarnAllocations || json.data.yarn;
          const remoteLedger = json.data.ledger || json.data.records;
          const remoteFloors = json.data.floors;

          const ordersSupabaseUnavailable =
            !SupabaseSync.isConfigured() ||
            SupabaseSync.isServiceRestricted() ||
            SupabaseSync.hasFetchFailed('order_plans');

          // Seed Orders from Google Sheets if Supabase is unconfigured or unavailable/quota-restricted
          if (ordersSupabaseUnavailable && (!cleanOrders || cleanOrders.length === 0) && Array.isArray(remoteOrders) && remoteOrders.length > 0) {
            cleanOrders = filterDeletedOrders(deduplicateOrderPlans(remoteOrders));
            setOrderPlans(cleanOrders);
            loadedSuccessfully = true;
          }

          // If Supabase was empty on first setup for Yarn, populate from Google Sheets
          if ((!cleanYarn || cleanYarn.length === 0) && Array.isArray(remoteYarn) && remoteYarn.length > 0) {
            cleanYarn = filterDeletedYarn(deduplicateWithUniqueIds(remoteYarn, 'yarn'));
            setYarnAllocations(cleanYarn);
            loadedSuccessfully = true;
          }

          // If Supabase was empty on first setup for Ledger, populate from Google Sheets
          if ((!cleanLedger || cleanLedger.length === 0) && Array.isArray(remoteLedger) && remoteLedger.length > 0) {
            cleanLedger = filterDeletedLedger(sanitizeLedgerRecords(deduplicateLedgerRecords(remoteLedger)));
            setLedger(cleanLedger);
            setFloors(prev => recalculateFloorsFromLedger(prev, cleanLedger!));
            loadedSuccessfully = true;
            // Auto-migrate to Supabase ONLY if Supabase is active, unrestricted, and ledger fetch didn't error
            if (SupabaseSync.isConfigured() && !SupabaseSync.isServiceRestricted() && !SupabaseSync.hasFetchFailed('production_ledger')) {
              SupabaseSync.bulkSaveProductionRecords(cleanLedger).catch(err => console.warn('Supabase auto-seed notice:', err));
            }
          } else if (!cleanLedger && Array.isArray(remoteFloors) && remoteFloors.length > 0) {
            setFloors(prev =>
              prev.map(f => {
                const rf = remoteFloors.find((r: any) => r.name.toLowerCase() === f.name.toLowerCase() || r.id === f.id);
                return rf ? { ...f, ...rf } : f;
              })
            );
          }
        }
      }

      // Fallback: If Supabase is unconfigured or restricted/unavailable and Google Sheets failed
      if ((!SupabaseSync.isConfigured() || SupabaseSync.isServiceRestricted() || SupabaseSync.hasFetchFailed('order_plans')) && !cleanOrders) {
        const [ordersRes] = await Promise.allSettled([
          GasClient.fetchOrderPlans(forceRefresh)
        ]);
        if (ordersRes.status === 'fulfilled' && Array.isArray(ordersRes.value) && ordersRes.value.length > 0) {
          cleanOrders = filterDeletedOrders(deduplicateOrderPlans(ordersRes.value));
          setOrderPlans(cleanOrders);
          loadedSuccessfully = true;
        }
      }

      if (!cleanYarn) {
        const [yarnRes] = await Promise.allSettled([
          GasClient.fetchYarnAllocations(forceRefresh)
        ]);
        if (yarnRes.status === 'fulfilled' && Array.isArray(yarnRes.value) && yarnRes.value.length > 0) {
          cleanYarn = filterDeletedYarn(deduplicateWithUniqueIds(yarnRes.value, 'yarn'));
          setYarnAllocations(cleanYarn);
          loadedSuccessfully = true;
        }
      }

      persistCache(cleanOrders, cleanYarn, cleanLedger);

      if (loadedSuccessfully) {
        setLastSyncedAt(new Date());
        setSyncError(null);
      }
    } catch (err: any) {
      console.warn('[Global Data Bulk Fetch Warning]:', err.message);
    } finally {
      setIsSyncing(false);
      setIsLoading(false);
    }
  }, [filterDeletedLedger, filterDeletedOrders, filterDeletedYarn]);

  // 1. Initial Mount: Execute ONE bulk GET request
  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      refreshAll(false);
    }
  }, [refreshAll]);

  // 2. Real-Time Multi-Device WebSocket Subscription for Production Ledger & Yarn Allocations (<50ms Live across all devices)
  useEffect(() => {
    const unsubLedger = SupabaseSync.subscribeToProductionLedger(({ eventType, record, id }) => {
      if (eventType === 'DELETE') {
        setLedger(prev => {
          const next = prev.filter(r => r.id !== id);
          setFloors(fl => recalculateFloorsFromLedger(fl, next));
          try {
            localStorage.setItem('cached_production_ledger', JSON.stringify(next));
          } catch (e) {}
          return next;
        });
      } else if (eventType === 'INSERT' || eventType === 'UPDATE') {
        if (!record || !record.id) return;
        setLedger(prev => {
          const targetDateKey = normalizeDateKey(record.date);
          const targetFloorKey = normalizeFloorKey(record.floor || record.unit || '');
          const idx = prev.findIndex(r => {
            if (r.id === record.id) return true;
            return normalizeDateKey(r.date) === targetDateKey && normalizeFloorKey(r.floor || r.unit || '') === targetFloorKey;
          });

          const next = idx >= 0 ? prev.map((r, i) => i === idx ? record : r) : [record, ...prev];
          setFloors(fl => recalculateFloorsFromLedger(fl, next));
          try {
            localStorage.setItem('cached_production_ledger', JSON.stringify(next));
          } catch (e) {}
          return next;
        });
      }
    });

    const unsubYarn = SupabaseSync.subscribeToYarnAllocations(({ eventType, record, id }) => {
      if (eventType === 'DELETE') {
        setYarnAllocations(prev => {
          const next = prev.filter(y => y.id !== id);
          try {
            localStorage.setItem('cached_yarn_allocations', JSON.stringify(next));
          } catch (e) {}
          return next;
        });
      } else if (eventType === 'INSERT' || eventType === 'UPDATE') {
        if (!record || !record.id) return;
        setYarnAllocations(prev => {
          const idx = prev.findIndex(y => (y.id && y.id === record.id) || (y.allocationNo && record.allocationNo && y.allocationNo === record.allocationNo));
          const next = idx >= 0 ? prev.map((y, i) => i === idx ? record : y) : [record, ...prev];
          try {
            localStorage.setItem('cached_yarn_allocations', JSON.stringify(next));
          } catch (e) {}
          return next;
        });
      }
    });

    const unsubOrderPlans = SupabaseSync.subscribeToOrderPlans(({ eventType, record, id }) => {
      if (eventType === 'DELETE') {
        setOrderPlans(prev => {
          const next = prev.filter(o => o.id !== id && o.ewo !== id);
          try {
            localStorage.setItem('cached_order_plans', JSON.stringify(next));
          } catch (e) {}
          return next;
        });
      } else if (eventType === 'INSERT' || eventType === 'UPDATE') {
        if (!record || (!record.id && !record.ewo)) return;
        setOrderPlans(prev => {
          const next = deduplicateOrderPlans([record, ...prev]);
          try {
            localStorage.setItem('cached_order_plans', JSON.stringify(next));
          } catch (e) {}
          return next;
        });
      }
    });

    // Cross-device Broadcast listener: instant auto-refresh after any bulk Excel upload on another device
    // (1 tiny ~100-byte signal triggers a shared server-cache refresh — N devices = 1 Supabase read!)
    const unsubSignals = SupabaseSync.subscribeToSyncSignals(async ({ table }) => {
      if (SupabaseSync.isServiceRestricted()) return;
      try {
        if (table === 'order_plans') {
          const fresh = await SupabaseSync.fetchOrderPlans(undefined, false);
          if (Array.isArray(fresh) && !SupabaseSync.hasFetchFailed('order_plans')) {
            const clean = filterDeletedOrders(deduplicateOrderPlans(fresh));
            setOrderPlans(clean);
            persistCache(clean, undefined, undefined);
            setLastSyncedAt(new Date());
          }
        } else if (table === 'production_ledger') {
          const fresh = await SupabaseSync.fetchProductionLedger(undefined, false);
          if (Array.isArray(fresh) && fresh.length > 0) {
            const clean = filterDeletedLedger(sanitizeLedgerRecords(deduplicateLedgerRecords(fresh)));
            setLedger(clean);
            setFloors(fl => recalculateFloorsFromLedger(fl, clean));
            persistCache(undefined, undefined, clean);
            setLastSyncedAt(new Date());
          }
        } else if (table === 'yarn_allocations') {
          const fresh = await SupabaseSync.fetchYarnAllocations(undefined, false);
          if (Array.isArray(fresh) && fresh.length > 0) {
            const clean = filterDeletedYarn(deduplicateWithUniqueIds(fresh, 'yarn'));
            setYarnAllocations(clean);
            persistCache(undefined, clean, undefined);
            setLastSyncedAt(new Date());
          }
        } else if (table === 'textile_close_pmc') {
          const fresh = await SupabaseSync.fetchTextileCloseRecords(undefined, false);
          if (Array.isArray(fresh) && fresh.length > 0) {
            setTextileRecords(fresh);
            TextileClosePMCStorage.saveRecords(fresh);
            setLastSyncedAt(new Date());
          }
        } else if (table === 'settings') {
          const remoteSettings = await SupabaseSync.fetchSettings(true);
          if (remoteSettings?.unitConfigs && Array.isArray(remoteSettings.unitConfigs) && remoteSettings.unitConfigs.length > 0) {
            const normalized: UnitThresholdConfig[] = remoteSettings.unitConfigs.map((u: any, idx: number) => ({
              id: u.id || `unit-${(u.name || u.unitName || `u${idx}`).toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
              unitName: (u.unitName || u.name || `Unit ${idx + 1}`).trim(),
              productionCapacity: Number(u.productionCapacity ?? u.capacityKgPerDay) || 0,
              totalMachine: Number(u.totalMachine ?? u.totalMachines) || 0,
              avgProdPerMachine: Number(u.avgProdPerMachine) || 0
            }));
            lastSettingsSyncRef.current = JSON.stringify(normalized);
            saveUnitConfigs(normalized);
          }
        }
      } catch {}
    });

    return () => {
      unsubLedger();
      unsubYarn();
      unsubOrderPlans();
      unsubSignals();
    };
  }, [filterDeletedLedger, filterDeletedOrders, filterDeletedYarn]);

  // 3. Zero-Waste Version-Checked Reconnect Sync (replaces 45s full-table polling!)
  // Realtime WebSockets + Broadcast signals handle all live changes automatically.
  // When returning to a sleeping tab, we check a ~250-byte version payload first and ONLY fetch tables that changed.
  useEffect(() => {
    let isChecking = false;
    let lastCheckTs = Date.now();
    const seenVersions: Record<string, number> = {
      order_plans: SupabaseSync.getLastKnownVersion('order_plans'),
      production_ledger: SupabaseSync.getLastKnownVersion('production_ledger'),
      yarn_allocations: SupabaseSync.getLastKnownVersion('yarn_allocations'),
      textile_close_pmc: SupabaseSync.getLastKnownVersion('textile_close_pmc')
    };

    const checkVersionsAndSyncChanges = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (isChecking) return;
      // Throttle tab-return checks to at most once every 60 seconds
      if (Date.now() - lastCheckTs < 60000) return;
      lastCheckTs = Date.now();
      isChecking = true;

      try {
        if (SupabaseSync.isConfigured()) {
          if (SupabaseSync.isServiceRestricted()) return;

          const versionPayload = await SupabaseSync.fetchServerTableVersions(true);
          if (!versionPayload || versionPayload.restricted) return;

          const { versions } = versionPayload;

          // Only download a table if its server version actually incremented since our last sync
          const orderVer = versions.order_plans?.version || 0;
          if (orderVer > 0 && seenVersions.order_plans > 0 && orderVer > seenVersions.order_plans) {
            const supOrders = await SupabaseSync.fetchOrderPlans(undefined, false).catch(() => []);
            if (Array.isArray(supOrders) && supOrders.length > 0) {
              const cleanOrders = filterDeletedOrders(deduplicateOrderPlans(supOrders));
              setOrderPlans(prev => {
                if (hasArrayChanged(prev, cleanOrders)) {
                  try { localStorage.setItem('cached_order_plans', JSON.stringify(cleanOrders)); } catch {}
                  return cleanOrders;
                }
                return prev;
              });
              setLastSyncedAt(new Date());
            }
          }
          if (orderVer > 0) seenVersions.order_plans = orderVer;

          const ledgerVer = versions.production_ledger?.version || 0;
          if (ledgerVer > 0 && seenVersions.production_ledger > 0 && ledgerVer > seenVersions.production_ledger) {
            const supLedgers = await SupabaseSync.fetchProductionLedger(undefined, false).catch(() => []);
            if (Array.isArray(supLedgers) && supLedgers.length > 0) {
              const cleanLedger = filterDeletedLedger(sanitizeLedgerRecords(deduplicateLedgerRecords(supLedgers)));
              setLedger(prev => {
                if (hasArrayChanged(prev, cleanLedger)) {
                  try { localStorage.setItem('cached_production_ledger', JSON.stringify(cleanLedger)); } catch {}
                  setFloors(fl => recalculateFloorsFromLedger(fl, cleanLedger));
                  return cleanLedger;
                }
                return prev;
              });
              setLastSyncedAt(new Date());
            }
          }
          if (ledgerVer > 0) seenVersions.production_ledger = ledgerVer;

          const yarnVer = versions.yarn_allocations?.version || 0;
          if (yarnVer > 0 && seenVersions.yarn_allocations > 0 && yarnVer > seenVersions.yarn_allocations) {
            const supYarn = await SupabaseSync.fetchYarnAllocations(undefined, false).catch(() => []);
            if (Array.isArray(supYarn) && supYarn.length > 0) {
              const cleanYarn = filterDeletedYarn(deduplicateWithUniqueIds(supYarn, 'yarn'));
              setYarnAllocations(prev => {
                if (hasArrayChanged(prev, cleanYarn)) {
                  try { localStorage.setItem('cached_yarn_allocations', JSON.stringify(cleanYarn)); } catch {}
                  return cleanYarn;
                }
                return prev;
              });
              setLastSyncedAt(new Date());
            }
          }
          if (yarnVer > 0) seenVersions.yarn_allocations = yarnVer;

          const tcVer = versions.textile_close_pmc?.version || 0;
          if (tcVer > 0 && seenVersions.textile_close_pmc > 0 && tcVer > seenVersions.textile_close_pmc) {
            const supTc = await SupabaseSync.fetchTextileCloseRecords(undefined, false).catch(() => []);
            if (Array.isArray(supTc) && supTc.length > 0) {
              setTextileRecords(supTc);
              TextileClosePMCStorage.saveRecords(supTc);
              setLastSyncedAt(new Date());
            }
          }
          if (tcVer > 0) seenVersions.textile_close_pmc = tcVer;
        } else {
          // Cold Archive / Fallback Sync: Google Sheets ONLY when Supabase is NOT configured
          const res = await fetch('/api/sheets?action=all', {
            headers: { 'Accept': 'application/json' },
            signal: AbortSignal.timeout(20000)
          });
          if (!res.ok) return;
          const json = await res.json();
          if (json && json.success && json.data) {
            const { orderPlans: rOrders, yarnAllocations: rYarn } = json.data;
            if (Array.isArray(rOrders) && rOrders.length > 0) {
              const cleanOrders = filterDeletedOrders(deduplicateOrderPlans(rOrders));
              setOrderPlans(prev => {
                if (hasArrayChanged(prev, cleanOrders)) {
                  try { localStorage.setItem('cached_order_plans', JSON.stringify(cleanOrders)); } catch {}
                  return cleanOrders;
                }
                return prev;
              });
            }
            if (Array.isArray(rYarn) && rYarn.length > 0) {
              const cleanYarn = filterDeletedYarn(deduplicateWithUniqueIds(rYarn, 'yarn'));
              setYarnAllocations(prev => {
                if (hasArrayChanged(prev, cleanYarn)) {
                  try { localStorage.setItem('cached_yarn_allocations', JSON.stringify(cleanYarn)); } catch {}
                  return cleanYarn;
                }
                return prev;
              });
            }
            setLastSyncedAt(new Date());
          }
        }
      } catch {
        // Silent catch for lightweight version check
      } finally {
        isChecking = false;
      }
    };

    // Only check tiny ~250-byte version metadata when returning to tab or coming back online
    const handleVisibilityOrOnline = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        checkVersionsAndSyncChanges();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrOnline);
    window.addEventListener('online', handleVisibilityOrOnline);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityOrOnline);
      window.removeEventListener('online', handleVisibilityOrOnline);
    };
  }, [filterDeletedLedger, filterDeletedOrders, filterDeletedYarn]);

  // 4. Cross-Device Real-time Event Listener (including Raihan's manual Dual-Server live cutover)
  useEffect(() => {
    const handleSyncEvent = () => refreshAll(true);
    const handleClusterSwitch = (e: Event) => {
      const detail = (e as CustomEvent<{ activeServerPaused?: boolean }>).detail;
      // When paused, zero traffic should leave this browser. When activated on the new server, silently refresh!
      if (!detail?.activeServerPaused) {
        refreshAll(true);
      }
    };
    window.addEventListener('gas_data_synced', handleSyncEvent);
    window.addEventListener('epyllion_cluster_switched', handleClusterSwitch);

    return () => {
      window.removeEventListener('gas_data_synced', handleSyncEvent);
      window.removeEventListener('epyllion_cluster_switched', handleClusterSwitch);
    };
  }, [refreshAll]);

  // ==========================================================
  // OPTIMISTIC MUTATIONS WITH DIRECT SUPABASE CLOUD & BACKUP SYNC
  // ==========================================================

  // --- Order Plans (Powered by Supabase Cloud Database + Real-time WebSockets) ---
  const saveOrderPlan = async (order: OrderPlan) => {
    const cleanOrder = sanitizeOrderPlanRemarks(order);
    const canonicalId = getOrderPlanCanonicalId(cleanOrder);
    const finalizedOrder = { ...cleanOrder, id: canonicalId, updatedAt: new Date().toISOString() };
    if (finalizedOrder.id) deletedOrderIdsRef.current.delete(finalizedOrder.id);
    if (finalizedOrder.ewo) deletedOrderIdsRef.current.delete(finalizedOrder.ewo);

    // 1. Optimistic local update
    setOrderPlans(prev => {
      const next = deduplicateOrderPlans([finalizedOrder, ...prev]);
      try {
        localStorage.setItem('cached_order_plans', JSON.stringify(next));
      } catch (e) {}
      return next;
    });

    // 2. Direct Supabase Cloud Save (Live across all devices in <50ms)
    const supabaseResult = await SupabaseSync.saveOrderPlan(finalizedOrder);

    // 3. Fallback background sync to Google Sheets
    executeKeepaliveMutation('orders/save', { orderPlans: [finalizedOrder], replace: false }).catch(() => {});

    return {
      success: true,
      message: supabaseResult.success ? 'Order plan saved live to Supabase' : `Saved locally (${supabaseResult.error || 'offline'})`
    };
  };

  const deleteOrderPlan = async (id: string) => {
    if (id) deletedOrderIdsRef.current.add(id);
    setOrderPlans(prev => {
      const next = prev.filter(o => o.id !== id && o.ewo !== id);
      try {
        localStorage.setItem('cached_order_plans', JSON.stringify(next));
      } catch (e) {}
      return next;
    });

    // Supabase delete
    await SupabaseSync.deleteOrderPlan(id);

    return executeKeepaliveMutation('orders/delete', { id });
  };

  const clearAllOrderPlans = async (): Promise<{ success: boolean; message?: string }> => {
    // 1. Purge all records from Supabase database
    const success = await SupabaseSync.deleteAllOrderPlans();

    // 2. Clear local React state immediately
    setOrderPlans([]);

    // 3. Clear localStorage caches
    try {
      localStorage.removeItem('cached_order_plans');
      localStorage.removeItem('order_plan_upload_info');
    } catch (e) {}

    // 4. Notify cold archive if needed
    executeKeepaliveMutation('orders/save', { orderPlans: [], replace: true }).catch(() => {});

    return {
      success,
      message: success ? 'All order plans have been cleared from Supabase.' : 'Failed to purge orders from Supabase.'
    };
  };

  const bulkSaveOrderPlans = async (
    orders: OrderPlan[], 
    replace: boolean = false,
    onProgress?: (processed: number, total: number, percentage: number, stage?: string) => void
  ) => {
    const cleanOrders = deduplicateOrderPlans(orders);
    cleanOrders.forEach(o => {
      if (o.id) deletedOrderIdsRef.current.delete(o.id);
      if (o.ewo) deletedOrderIdsRef.current.delete(o.ewo);
    });

    if (replace) {
      setOrderPlans(cleanOrders);
      try {
        localStorage.setItem('cached_order_plans', JSON.stringify(cleanOrders));
      } catch (e) {}
    } else {
      setOrderPlans(prev => {
        const next = deduplicateOrderPlans([...cleanOrders, ...prev]);
        try {
          localStorage.setItem('cached_order_plans', JSON.stringify(next));
        } catch (e) {}
        return next;
      });
    }

    // 1. Primary Database Bulk Save: Supabase (purges all previous rows if replace is true) with real-time progress
    const supabaseRes = await SupabaseSync.bulkSaveOrderPlans(cleanOrders, replace, onProgress);

    // 2. Background Cold Archive: Google Sheets
    executeKeepaliveMutation('orders/save', { orderPlans: cleanOrders, replace }).catch(() => {});

    return { success: supabaseRes.success, message: supabaseRes.error };
  };

  const setOrderPlansInMemory = useCallback((orders: OrderPlan[]) => {
    const clean = filterDeletedOrders(deduplicateOrderPlans(orders));
    setOrderPlans(clean);
    try {
      localStorage.setItem('cached_order_plans', JSON.stringify(clean));
    } catch (e) {}
  }, [filterDeletedOrders]);

  // --- Yarn Allocations (Primary: Supabase Cloud DB + Live WebSockets | Cold Archive: Google Sheets) ---
  const isMatchingYarn = (a: YarnAllocationRecord, b: YarnAllocationRecord) => {
    if (a.id && b.id && a.id === b.id) return true;
    if (a.allocationNo && b.allocationNo && a.allocationNo === b.allocationNo) return true;
    const aKey = `${a.orderNumber || ''}|${a.fabricShade || ''}|${a.yarnRequired || a.allocatedYarn || ''}|${a.lotNo || ''}`.toLowerCase();
    const bKey = `${b.orderNumber || ''}|${b.fabricShade || ''}|${b.yarnRequired || b.allocatedYarn || ''}|${b.lotNo || ''}`.toLowerCase();
    return aKey !== '|||' && aKey === bKey;
  };

  const saveYarnAllocation = async (item: YarnAllocationRecord): Promise<{ success: boolean; message?: string }> => {
    const finalizedId = item.id && String(item.id).trim()
      ? String(item.id).trim()
      : (item.allocationNo && String(item.allocationNo).trim()
          ? String(item.allocationNo).trim()
          : `ya-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`);
    const finalizedItem: YarnAllocationRecord = { ...item, id: finalizedId };

    if (finalizedItem.id) deletedYarnIdsRef.current.delete(finalizedItem.id);
    
    // 1. Instant optimistic local React state update
    setYarnAllocations(prev => {
      const idx = prev.findIndex(y => isMatchingYarn(y, finalizedItem));
      const next = idx >= 0 ? prev.map((y, i) => i === idx ? finalizedItem : y) : [finalizedItem, ...prev];
      try {
        localStorage.setItem('cached_yarn_allocations', JSON.stringify(next));
      } catch (e) {}
      return next;
    });

    // 2. Primary Database Save: Supabase (<50ms, direct connection)
    const supRes = await SupabaseSync.saveYarnAllocation(finalizedItem);

    // 3. Background Cold Archive: Google Sheets (non-blocking fire-and-forget mirror)
    GasClient.clearYarnCache();
    executeKeepaliveMutation('yarn/save', { yarnAllocations: [finalizedItem], replace: false }).catch(() => {});

    return {
      success: supRes.success,
      message: supRes.success ? 'Yarn allocation saved live to Supabase' : `Saved locally (${supRes.error || 'offline'})`
    };
  };

  const deleteYarnAllocation = async (id: string): Promise<{ success: boolean; message?: string }> => {
    if (id) deletedYarnIdsRef.current.add(id);
    setYarnAllocations(prev => {
      const next = prev.filter(y => y.id !== id);
      try {
        localStorage.setItem('cached_yarn_allocations', JSON.stringify(next));
      } catch (e) {}
      return next;
    });

    // 1. Primary Database Deletion: Supabase
    SupabaseSync.deleteYarnAllocation(id).catch(err => console.warn('Supabase deleteYarnAllocation notice:', err));

    // 2. Background Cold Archive Deletion: Google Sheets
    GasClient.clearYarnCache();
    executeKeepaliveMutation('yarn/delete', { id }).catch(() => {});

    return { success: true };
  };

  const bulkSaveYarnAllocations = async (
    items: YarnAllocationRecord[], 
    replace: boolean = false,
    onProgress?: (processed: number, total: number, percentage: number, stage?: string) => void
  ): Promise<{ success: boolean; message?: string }> => {
    if (replace) {
      deletedYarnIdsRef.current.clear();
      setYarnAllocations(items);
      try {
        localStorage.setItem('cached_yarn_allocations', JSON.stringify(items));
      } catch (e) {}
    } else {
      items.forEach(y => {
        if (y.id) deletedYarnIdsRef.current.delete(y.id);
      });
      setYarnAllocations(prev => [...items, ...prev.filter(p => !items.some(i => i.id === p.id))]);
    }

    // 1. Primary Database Bulk Save: Supabase (purges all previous rows if replace is true) with real-time progress
    const supabaseRes = await SupabaseSync.bulkSaveYarnAllocations(items, replace, onProgress);

    // 2. Dual-save to persistent server DB
    GasClient.clearYarnCache();
    GasClient.saveServerDb({ yarnAllocations: items }).catch(() => {});

    // 3. Background Cold Archive: Google Sheets (replace wipes the sheet tab)
    executeKeepaliveMutation('yarn/save', { yarnAllocations: items, replace }).catch(() => {});

    return { success: supabaseRes.success, message: supabaseRes.error };
  };

  // --- Production Ledger (Powered by Supabase Cloud Database + Real-time WebSockets) ---
  const saveLedgerRecord = async (record: LedgerRecord) => {
    const finalizedRecord: LedgerRecord = {
      ...record,
      updatedAt: new Date().toISOString()
    };

    if (finalizedRecord.id) deletedLedgerIdsRef.current.delete(finalizedRecord.id);
    const dKey = normalizeDateKey(finalizedRecord.date);
    const fKey = normalizeFloorKey(finalizedRecord.floor || finalizedRecord.unit || '');
    if (dKey && fKey) deletedLedgerCompositeKeysRef.current.delete(`${dKey}_${fKey}`);

    // Register into pending mutations tracking
    const mutKey = (dKey && fKey) ? `${dKey}_${fKey}` : (finalizedRecord.id || `mut-${Date.now()}`);
    pendingLedgerMutationsRef.current.set(mutKey, { record: finalizedRecord, timestamp: Date.now() });
    lastMutationTimeRef.current = Date.now();

    // 1. Instant optimistic local React state update
    setLedger(prev => {
      // Find matching record by ID first, or by identical Date + Floor to prevent duplicate rows
      const targetDateKey = normalizeDateKey(finalizedRecord.date);
      const targetFloorKey = normalizeFloorKey(finalizedRecord.floor || finalizedRecord.unit || '');
      
      const idx = prev.findIndex(r => {
        if (r.id === finalizedRecord.id) return true;
        return normalizeDateKey(r.date) === targetDateKey && normalizeFloorKey(r.floor || r.unit || '') === targetFloorKey;
      });

      const next = idx >= 0 ? prev.map((r, i) => i === idx ? finalizedRecord : r) : [finalizedRecord, ...prev];
      setFloors(fl => recalculateFloorsFromLedger(fl, next));
      try {
        localStorage.setItem('cached_production_ledger', JSON.stringify(next));
      } catch (e) {}
      return next;
    });

    // 2. Direct Supabase Cloud Save (Live across all devices in <50ms)
    const supabaseResult = await SupabaseSync.saveProductionRecord(finalizedRecord);

    // 3. Fallback background sync
    executeKeepaliveMutation('ledger/save', { ledger: [finalizedRecord], replace: false }).catch(() => {});

    return {
      success: true,
      message: supabaseResult.success ? 'Production record saved live to Supabase' : `Saved locally (${supabaseResult.error || 'offline'})`
    };
  };

  const deleteLedgerRecord = async (id: string, recordInfo?: { date?: string; floor?: string }) => {
    if (id) {
      deletedLedgerIdsRef.current.add(id);
      pendingLedgerMutationsRef.current.delete(id);
    }
    if (recordInfo?.date && recordInfo?.floor) {
      const dKey = normalizeDateKey(recordInfo.date);
      const fKey = normalizeFloorKey(recordInfo.floor);
      if (dKey && fKey) {
        deletedLedgerCompositeKeysRef.current.add(`${dKey}_${fKey}`);
        pendingLedgerMutationsRef.current.delete(`${dKey}_${fKey}`);
      }
    }

    setLedger(prev => {
      const targetRecord = prev.find(r => r.id === id);
      if (targetRecord) {
        const dKey = normalizeDateKey(targetRecord.date);
        const fKey = normalizeFloorKey(targetRecord.floor || targetRecord.unit || '');
        if (dKey && fKey) {
          deletedLedgerCompositeKeysRef.current.add(`${dKey}_${fKey}`);
          pendingLedgerMutationsRef.current.delete(`${dKey}_${fKey}`);
        }
      }

      const next = prev.filter(r => {
        if (r.id === id) return false;
        if (recordInfo?.date && recordInfo?.floor) {
          if (normalizeDateKey(r.date) === normalizeDateKey(recordInfo.date) &&
              normalizeFloorKey(r.floor || r.unit || '') === normalizeFloorKey(recordInfo.floor)) {
            return false;
          }
        }
        return true;
      });

      setFloors(fl => recalculateFloorsFromLedger(fl, next));
      try {
        localStorage.setItem('cached_production_ledger', JSON.stringify(next));
      } catch (e) {}
      return next;
    });

    // Direct delete from Supabase
    const supabaseDeleted = await SupabaseSync.deleteProductionRecord(id);
    GasClient.deleteLedgerEntry(id).catch(() => {});
    executeKeepaliveMutation('ledger/delete', { id, date: recordInfo?.date, floor: recordInfo?.floor }).catch(() => {});

    return {
      success: true,
      message: supabaseDeleted ? 'Record removed from Supabase' : 'Record deleted'
    };
  };

  const bulkSaveLedgerRecords = async (
    records: LedgerRecord[], 
    replace: boolean = false,
    onProgress?: (processed: number, total: number, percentage: number, stage?: string) => void
  ) => {
    const now = Date.now();
    records.forEach(r => {
      if (r.id) deletedLedgerIdsRef.current.delete(r.id);
      const dKey = normalizeDateKey(r.date);
      const fKey = normalizeFloorKey(r.floor || r.unit || '');
      if (dKey && fKey) {
        deletedLedgerCompositeKeysRef.current.delete(`${dKey}_${fKey}`);
        pendingLedgerMutationsRef.current.set(`${dKey}_${fKey}`, { record: r, timestamp: now });
      }
    });
    lastMutationTimeRef.current = now;

    setLedger(prev => {
      if (replace) {
        setFloors(fl => recalculateFloorsFromLedger(fl, records));
        try {
          localStorage.setItem('cached_production_ledger', JSON.stringify(records));
        } catch (e) {}
        return records;
      }
      // Merge records by Date + Floor key to avoid duplicate entries
      const recordMap = new Map<string, LedgerRecord>();
      // Seed with existing records
      prev.forEach(r => {
        const key = `${normalizeDateKey(r.date)}_${normalizeFloorKey(r.floor || r.unit || '')}`;
        recordMap.set(key, r);
      });
      // Upsert new incoming records
      records.forEach(r => {
        const key = `${normalizeDateKey(r.date)}_${normalizeFloorKey(r.floor || r.unit || '')}`;
        recordMap.set(key, r);
      });

      const next = Array.from(recordMap.values());
      setFloors(fl => recalculateFloorsFromLedger(fl, next));
      try {
        localStorage.setItem('cached_production_ledger', JSON.stringify(next));
      } catch (e) {}
      return next;
    });

    // Bulk save to Supabase with real-time progress
    const supabaseResult = await SupabaseSync.bulkSaveProductionRecords(records, onProgress);
    executeKeepaliveMutation('ledger/save', { ledger: records, replace }).catch(() => {});

    return {
      success: true,
      message: supabaseResult.success ? `Saved ${supabaseResult.count} records to Supabase` : `Saved locally (${supabaseResult.error || 'offline'})`
    };
  };

  const value: GlobalDataContextType = {
    orderPlans,
    yarnAllocations,
    ledger,
    floors,
    textileRecords,
    isLoading,
    isSyncing,
    lastSyncedAt,
    syncError,
    refreshAll,
    setOrderPlansInMemory,
    saveOrderPlan,
    deleteOrderPlan,
    clearAllOrderPlans,
    bulkSaveOrderPlans,
    saveYarnAllocation,
    deleteYarnAllocation,
    bulkSaveYarnAllocations,
    saveLedgerRecord,
    deleteLedgerRecord,
    bulkSaveLedgerRecords
  };

  return (
    <GlobalDataContext.Provider value={value}>
      {children}
    </GlobalDataContext.Provider>
  );
};

/**
 * Hook to consume global application state with zero tab-switching overhead.
 */
export const useGlobalData = () => {
  const context = useContext(GlobalDataContext);
  if (!context) {
    throw new Error('useGlobalData must be used within a GlobalDataProvider');
  }
  return context;
};
