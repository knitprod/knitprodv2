/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { 
  Plus, 
  Edit2,
  Calendar, 
  Layers, 
  Cpu, 
  AlertTriangle, 
  Wrench, 
  Users, 
  X,
  TrendingUp,
  Calculator,
  Truck
} from 'lucide-react';
import { LedgerRecord } from '../types';
import { 
  getTargetKgForUnit, 
  getTotalMachinesForUnit, 
  getAvgProdPerMachineForUnit, 
  getProductionCapacityForUnit,
  getUnitConfigs,
  saveUnitConfigs,
  UnitThresholdConfig
} from '../lib/unitStore';
import { UserRecord } from './UserManagementView';
import { ALL_FACTORY_FLOORS, getAllFactoryFloors, normalizeFloorKey, isAntuSuperAdmin } from '../lib/userPermissions';
import { ShieldCheck, Lock } from 'lucide-react';

interface AddProductionRecordModalProps {
  isOpen: boolean;
  onClose: () => void;
  record: LedgerRecord | null;
  onChange: (field: keyof LedgerRecord | Partial<LedgerRecord>, value?: any) => void;
  onSave: (e: React.FormEvent) => void;
  errors: Record<string, string>;
  isEdit?: boolean;
  title?: string;
  submitLabel?: string;
  allowedFloors?: string[];
  currentUser?: UserRecord | null;
}

interface SparePartItem {
  id: string;
  name: string;
  qty: number | '';
}

function parseSparePartsString(rawName?: string, rawQty?: number): SparePartItem[] {
  if (!rawName || rawName.trim() === '') {
    if (rawQty && rawQty > 0) {
      return [{ id: 'sp-1', name: 'Spare Parts', qty: rawQty }];
    }
    return [{ id: 'sp-1', name: '', qty: '' }];
  }

  // Check if string contains comma-separated parts like "Bearing(60), Nozel (20), Total 80"
  const parts = rawName.split(',').map(s => s.trim()).filter(Boolean);
  const items: SparePartItem[] = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (/^total\b/i.test(part)) continue;
    const match = part.match(/^(.+?)\s*\(\s*(\d+(?:\.\d+)?)\s*\)$/);
    if (match) {
      items.push({
        id: `sp-${i}-${Date.now()}`,
        name: match[1].trim(),
        qty: parseFloat(match[2]) || ''
      });
    } else {
      items.push({
        id: `sp-${i}-${Date.now()}`,
        name: part,
        qty: (parts.length === 1 && rawQty && rawQty > 0) ? rawQty : ''
      });
    }
  }

  return items.length > 0 ? items : [{ id: 'sp-1', name: '', qty: '' }];
}

function formatSpareParts(items: SparePartItem[]): { formattedName: string; totalQty: number } {
  const activeItems = items.filter(it => it.name.trim() !== '' || (typeof it.qty === 'number' && it.qty > 0) || (typeof it.qty === 'string' && it.qty.trim() !== ''));
  if (activeItems.length === 0) {
    return { formattedName: '', totalQty: 0 };
  }

  const totalQty = activeItems.reduce((acc, curr) => {
    const q = typeof curr.qty === 'number' ? curr.qty : (parseFloat(String(curr.qty)) || 0);
    return acc + q;
  }, 0);

  const formattedItems = activeItems.map(it => {
    const q = typeof it.qty === 'number' ? it.qty : (parseFloat(String(it.qty)) || 0);
    const name = it.name.trim() || 'Spare Part';
    return `${name}(${q})`;
  });

  const formattedName = formattedItems.join(', ');
  return { formattedName, totalQty };
}

export default function AddProductionRecordModal({
  isOpen,
  onClose,
  record,
  onChange,
  onSave,
  errors,
  isEdit = false,
  title,
  submitLabel,
  allowedFloors,
  currentUser
}: AddProductionRecordModalProps) {
  // Subscribe to reactive unit settings (Hooks MUST be called unconditionally at top)
  const [unitConfigs, setUnitConfigs] = React.useState<UnitThresholdConfig[]>(() => getUnitConfigs());

  React.useEffect(() => {
    const handleUpdate = () => {
      setUnitConfigs(getUnitConfigs());
    };
    window.addEventListener('unit_configs_updated', handleUpdate);
    return () => {
      window.removeEventListener('unit_configs_updated', handleUpdate);
    };
  }, []);

  const allFloors = React.useMemo(() => getAllFactoryFloors(), [unitConfigs]);
  const isSuperAdmin = isAntuSuperAdmin(currentUser);
  const isAdmin = currentUser?.userType === 'Admin';
  
  // Calculate allowed floors safely for current user (only Antu has all floors unconditionally)
  const floors = React.useMemo(() => {
    if (isSuperAdmin) return allFloors;

    const userUnits = (allowedFloors && allowedFloors.length > 0)
      ? allowedFloors
      : (currentUser?.assignedUnits && currentUser.assignedUnits.length > 0 ? currentUser.assignedUnits : []);

    if (userUnits.length > 0) {
      const normalizedUserUnits = userUnits.map(normalizeFloorKey).filter(Boolean);
      if (normalizedUserUnits.some(u => u.toLowerCase() === 'all' || u.toLowerCase() === 'allunits')) {
        return allFloors;
      }

      const result: string[] = [];
      const seenKeys = new Set<string>();
      normalizedUserUnits.forEach(u => {
        const match = allFloors.find(f => normalizeFloorKey(f) === normalizeFloorKey(u));
        const finalName = match || u;
        const cleanKey = finalName.toLowerCase().replace(/[-\s_]/g, '');
        if (cleanKey && !seenKeys.has(cleanKey)) {
          seenKeys.add(cleanKey);
          result.push(finalName);
        }
      });
      if (result.length > 0) return result;
    }

    if (record?.floor) {
      const norm = normalizeFloorKey(record.floor);
      const match = allFloors.find(f => normalizeFloorKey(f) === norm);
      return [match || norm || 'EKL'];
    }

    return allFloors;
  }, [isSuperAdmin, allowedFloors, currentUser?.assignedUnits, record?.floor, allFloors]);

  // Keep record.floor in sync with valid options
  React.useEffect(() => {
    if (isOpen && record) {
      const currentNorm = normalizeFloorKey(record.floor || '');
      const validOption = floors.find(f => normalizeFloorKey(f) === currentNorm) || floors[0] || 'EKL';
      if (!record.floor || normalizeFloorKey(record.floor) !== normalizeFloorKey(validOption)) {
        onChange('floor', validOption);
      }
    }
  }, [isOpen, record?.floor, floors]);

  // Local state for dynamic spare parts items
  const [sparePartsList, setSparePartsList] = React.useState<SparePartItem[]>(() => 
    parseSparePartsString(record?.otherSparePartsName, record?.otherSparePartsQty)
  );

  // Sync spare parts when modal opens or record changes
  React.useEffect(() => {
    if (isOpen && record) {
      const parsed = parseSparePartsString(record.otherSparePartsName, record.otherSparePartsQty);
      setSparePartsList(parsed);
      const { formattedName, totalQty } = formatSpareParts(parsed);
      if (formattedName !== (record.otherSparePartsName || '') || totalQty !== (record.otherSparePartsQty || 0)) {
        onChange({
          otherSparePartsName: formattedName,
          otherSparePartsQty: totalQty
        });
      }
    }
  }, [isOpen, record?.id]);

  const liveSparePartsSummary = React.useMemo(() => {
    return formatSpareParts(sparePartsList);
  }, [sparePartsList]);

  const handleUpdateSparePart = (id: string, field: 'name' | 'qty', val: any) => {
    const updated = sparePartsList.map(item => {
      if (item.id === id) {
        return { ...item, [field]: val };
      }
      return item;
    });
    setSparePartsList(updated);
    const { formattedName, totalQty } = formatSpareParts(updated);
    onChange({
      otherSparePartsName: formattedName,
      otherSparePartsQty: totalQty
    });
  };

  const handleAddSparePart = () => {
    const newItem: SparePartItem = { id: `sp-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`, name: '', qty: '' };
    const updated: SparePartItem[] = [
      ...sparePartsList,
      newItem
    ];
    setSparePartsList(updated);
    const { formattedName, totalQty } = formatSpareParts(updated);
    onChange({
      otherSparePartsName: formattedName,
      otherSparePartsQty: totalQty
    });
  };

  const handleRemoveSparePart = (id: string) => {
    const filtered = sparePartsList.filter(item => item.id !== id);
    const updated: SparePartItem[] = filtered.length > 0 ? filtered : [{ id: `sp-${Date.now()}`, name: '', qty: '' }];
    setSparePartsList(updated);
    const { formattedName, totalQty } = formatSpareParts(updated);
    onChange({
      otherSparePartsName: formattedName,
      otherSparePartsQty: totalQty
    });
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const { formattedName, totalQty } = formatSpareParts(sparePartsList);
    onChange({
      otherSparePartsName: formattedName,
      otherSparePartsQty: totalQty
    });
    onSave(e);
  };

  if (!isOpen || !record) return null;

  // Current floor setting values for live preview calculation
  const currentFloor = record.floor || (floors[0] || 'EKL');
  const isSubContact = currentFloor === 'Sub-Contact' || record.unit === 'Sub-Contact';
  const unitCapacity = getProductionCapacityForUnit(currentFloor);
  const avgProdPerMc = getAvgProdPerMachineForUnit(currentFloor);
  const totalM = getTotalMachinesForUnit(currentFloor) || record.totalMachines || 30;

  // 1. Shifts & Total Production
  const shiftA = Number(record.shiftA) || 0;
  const shiftB = Number(record.shiftB) || 0;
  const shiftC = Number(record.shiftC) || 0;
  const totalProduction = isSubContact
    ? (Number(record.totalProduction) || 0)
    : (shiftA + shiftB + shiftC);

  // 2. Sample & Bulk Production
  const sampleProd = Number(record.sampleProd) || 0;
  const bulkProd = Math.max(0, totalProduction - sampleProd);

  // 3. Machines & Utilization
  const runningSample = Number(record.runningSample) || 0;
  const runningBulk = record.runningBulk !== undefined ? Number(record.runningBulk) : Math.max(0, totalM - runningSample);
  const runningActiveMachines = runningBulk + runningSample;
  const idleMc = Math.max(0, totalM - runningActiveMachines);
  const machineUtilization = totalM > 0 ? parseFloat(((runningActiveMachines / totalM) * 100).toFixed(2)) : 0;
  const idleMcPct = totalM > 0 ? parseFloat(((idleMc / totalM) * 100).toFixed(2)) : 0;

  // 4. Target Bulk, Efficiency, Idle Production & Production Loss
  const targetBulk = Number((runningBulk * avgProdPerMc).toFixed(2));
  const efficiency = targetBulk > 0 ? parseFloat(((bulkProd / targetBulk) * 100).toFixed(2)) : 0;
  const capacityUtilization = unitCapacity > 0 ? parseFloat(((totalProduction / unitCapacity) * 100).toFixed(2)) : 0;
  const prodLossForSample = runningBulk > 0
    ? parseFloat((((bulkProd / runningBulk) * runningSample) - sampleProd).toFixed(2))
    : 0;
  const idleProduction = idleMc > 0 ? parseFloat((idleMc * avgProdPerMc).toFixed(2)) : 0;
  const productionLossForEff = Math.max(0, parseFloat((targetBulk - bulkProd).toFixed(2)));
  const proPerMc = runningActiveMachines > 0 ? parseFloat((totalProduction / runningActiveMachines).toFixed(2)) : 0;

  // 5. Quality, Hold & Scrap
  const reject = Number(record.reject) || 0;
  const rejectPct = totalProduction > 0 ? parseFloat(((reject / totalProduction) * 100).toFixed(2)) : 0;
  const hold = Number(record.hold) || 0;
  const holdPct = totalProduction > 0 ? parseFloat(((hold / totalProduction) * 100).toFixed(2)) : 0;
  const jhuteCutpcs = Number(record.jhuteCutpcs) || 0;
  const jhuteCutpcsPct = totalProduction > 0 ? parseFloat(((jhuteCutpcs / totalProduction) * 100).toFixed(2)) : 0;

  // 6. Needles & Sinkers
  const needleBroken = Number(record.needleBroken) || 0;
  const needlePerKg = needleBroken > 0 && totalProduction > 0
    ? parseFloat((totalProduction / needleBroken).toFixed(2))
    : 0;
  const sinkerBroken = Number(record.sinkerBroken) || 0;
  const sinkerPerKg = sinkerBroken > 0 && totalProduction > 0
    ? parseFloat((totalProduction / sinkerBroken).toFixed(2))
    : 0;

  // 7. Manpower
  const totalOperator = Number(record.totalOperator) || 0;
  const absent = Number(record.absent) || 0;
  const absentPct = totalOperator > 0 ? parseFloat(((absent / totalOperator) * 100).toFixed(2)) : 0;

  // 8. Sub-Contact Achievment-Circular live calculation
  const subTarget = Number(record.target) || 0;
  const autoAchievment = subTarget > 0 ? parseFloat(((totalProduction / subTarget) * 100).toFixed(2)) : 0;
  const achievmentCircular = record.achievmentCircular !== undefined && record.achievmentCircular !== null
    ? Number(record.achievmentCircular)
    : autoAchievment;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/70 backdrop-blur-xs overflow-y-auto">
      <div className="relative w-full max-w-5xl rounded-2xl bg-white dark:bg-slate-900 border border-gray-100 dark:border-slate-800 p-4 sm:p-6 shadow-2xl space-y-4 max-h-[92vh] flex flex-col">
        
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 border-b border-gray-100 dark:border-slate-800 pb-3 shrink-0">
          <div className="flex items-center gap-3">
            <div className={`h-9 w-9 rounded-xl flex items-center justify-center shrink-0 ${
              isEdit 
                ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400' 
                : 'bg-blue-50 dark:bg-blue-950/50 text-[#0F4C81] dark:text-blue-400'
            }`}>
              {isEdit ? <Edit2 className="h-5 w-5" /> : <Plus className="h-5 w-5" />}
            </div>
            <div>
              <h3 className="font-sans text-sm sm:text-base font-black text-gray-950 dark:text-white uppercase tracking-wider flex items-center gap-2">
                {title || (isEdit ? 'Edit Production Record' : 'Add Production Record')}
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  isEdit
                    ? 'bg-amber-500/10 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                    : 'bg-[#0F4C81]/10 text-[#0F4C81] dark:bg-blue-900/40 dark:text-blue-300'
                }`}>
                  {isEdit ? 'Full Edit Mode' : 'Settings-Integrated Form'}
                </span>
              </h3>
              <p className="text-[10px] text-gray-400 uppercase font-semibold">
                {isEdit 
                  ? `Editing complete production parameters for ${record.floor} on ${record.date}`
                  : 'Shift output, automated machine capacity, quality indices, consumables and manpower logs'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button 
              type="button"
              onClick={onClose}
              className="h-8 w-8 rounded-lg border border-gray-200 dark:border-slate-700 flex items-center justify-center text-gray-400 hover:text-gray-600 dark:hover:text-white cursor-pointer transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Live KPI Metric Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-gray-200/60 dark:border-slate-800 shrink-0">
          <div className="space-y-0.5">
            <div className="text-[9px] font-bold text-gray-400 uppercase">Total Prod</div>
            <div className="text-xs font-mono font-black text-[#0F4C81] dark:text-blue-400">
              {(totalProduction ?? 0).toLocaleString()} <span className="text-[9px]">Kg</span>
            </div>
          </div>
          <div className="space-y-0.5">
            <div className="text-[9px] font-bold text-gray-400 uppercase">Target Total</div>
            <div className="text-xs font-mono font-black text-indigo-600 dark:text-indigo-400">
              {((isSubContact ? subTarget : (Number(record.target) || 0)) ?? 0).toLocaleString()} <span className="text-[9px]">Kg</span>
            </div>
          </div>
          <div className="space-y-0.5">
            <div className="text-[9px] font-bold text-gray-400 uppercase">Sample Prod</div>
            <div className="text-xs font-mono font-black text-amber-600 dark:text-amber-400">
              {(sampleProd ?? 0).toLocaleString()} <span className="text-[9px]">Kg</span>
            </div>
          </div>
          <div className="space-y-0.5">
            <div className="text-[9px] font-bold text-gray-400 uppercase">Bulk Prod</div>
            <div className="text-xs font-mono font-black text-emerald-600 dark:text-emerald-400">
              {(bulkProd ?? 0).toLocaleString()} <span className="text-[9px]">Kg</span>
            </div>
          </div>
          <div className="space-y-0.5">
            <div className="text-[9px] font-bold text-gray-400 uppercase">
              {isSubContact ? 'Achievment %' : 'Efficiency'}
            </div>
            <div className={`text-xs font-mono font-black ${
              (isSubContact ? achievmentCircular : efficiency) >= 90 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
            }`}>
              {isSubContact ? achievmentCircular : efficiency}%
            </div>
          </div>
          <div className="space-y-0.5">
            <div className="text-[9px] font-bold text-gray-400 uppercase">
              {isSubContact ? 'Running Mills' : 'Running Bulk'}
            </div>
            <div className="text-xs font-mono font-black text-gray-800 dark:text-slate-100">
              {isSubContact 
                ? (record.totalRunningFactories ?? record.runningFactories ?? 0)
                : `${runningBulk} / ${totalM || record.totalMachines || 0}`}
              <span className="text-[9px] text-gray-400 font-normal"> {isSubContact ? 'Mills' : 'MC'}</span>
            </div>
          </div>
        </div>

        {/* Scrollable Form Body with Organized Sections */}
        <form onSubmit={handleFormSubmit} className="space-y-4 overflow-y-auto pr-1 flex-1">
          {errors.duplicate && (
            <div className="flex items-start gap-2.5 p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-300 text-xs shadow-xs animate-shake">
              <AlertTriangle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <span className="font-bold block">Double Entry Detected</span>
                <span className="text-[11px] leading-relaxed">{errors.duplicate}</span>
              </div>
            </div>
          )}
          
          {/* SECTION 1: GENERAL & DATES (Date, Floor, Month, Year) */}
          <div className="rounded-xl border border-gray-100 dark:border-slate-800 bg-gray-50/50 dark:bg-slate-800/20 p-4 space-y-3">
            <h4 className="font-sans text-[11px] font-black text-[#0F4C81] dark:text-blue-300 uppercase tracking-widest border-b border-gray-100 dark:border-slate-800 pb-1.5 flex items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5" /> 1. General & Scheduling Information
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
              <div className="space-y-1">
                <label className="text-[10px] font-bold uppercase text-gray-400">Date *</label>
                <input
                  type="date"
                  value={record.date ?? ''}
                  onChange={(e) => onChange('date', e.target.value)}
                  className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                  required
                />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-bold uppercase text-gray-400">Floor *</label>
                  {!isAdmin && allowedFloors && allowedFloors.length > 0 && (
                    <span className="inline-flex items-center gap-1 text-[9px] font-bold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40 px-1.5 py-0.5 rounded">
                      <ShieldCheck className="h-2.5 w-2.5" /> Assigned
                    </span>
                  )}
                  {isSuperAdmin && (
                    <span className="inline-flex items-center gap-1 text-[9px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-1.5 py-0.5 rounded">
                      Master Admin
                    </span>
                  )}
                  {!isSuperAdmin && isAdmin && (
                    <span className="inline-flex items-center gap-1 text-[9px] font-bold text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5 rounded">
                      Assigned Floors
                    </span>
                  )}
                </div>
                <select
                  value={
                    record.floor 
                      ? (floors.find(fl => normalizeFloorKey(fl) === normalizeFloorKey(record.floor)) || normalizeFloorKey(record.floor)) 
                      : (floors[0] || 'EKL')
                  }
                  onChange={(e) => onChange('floor', e.target.value)}
                  className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                >
                  {/* Fallback option if record.floor is not already in list */}
                  {record.floor && !floors.some(fl => normalizeFloorKey(fl) === normalizeFloorKey(record.floor)) && (
                    <option value={record.floor}>{normalizeFloorKey(record.floor)}</option>
                  )}
                  {floors.map((fl) => (
                    <option key={fl} value={fl}>{fl}</option>
                  ))}
                </select>
                {floors.length === 1 && !isSuperAdmin && (
                  <p className="text-[9px] text-gray-500 dark:text-slate-400 italic">
                    Restricted to your assigned floor: {floors[0]}
                  </p>
                )}
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold uppercase text-gray-400">Month</label>
                <input
                  type="text"
                  value={record.month || 'August'}
                  readOnly
                  className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-gray-600 dark:text-slate-300 outline-hidden"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold uppercase text-gray-400">Year</label>
                <input
                  type="number"
                  value={record.year || 2026}
                  readOnly
                  className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-gray-600 dark:text-slate-300 outline-hidden"
                />
              </div>
            </div>
          </div>

          {!isSubContact ? (
            /* ========================================================================= */
            /* IN-HOUSE FLOORS ONLY: EKL, EFL, EFL-2, Auto Stripe, Extension, ESL-Extension */
            /* ========================================================================= */
            <>
              {/* SECTION 2: PRODUCTION & SHIFTS (Target Total, Shift A, Shift B, Shift C, Total Production, Target Bulk, Bulk Prod., Sample Prod.) */}
              <div className="rounded-xl border border-gray-100 dark:border-slate-800 bg-gray-50/50 dark:bg-slate-800/20 p-4 space-y-3">
                <h4 className="font-sans text-[11px] font-black text-emerald-700 dark:text-emerald-400 uppercase tracking-widest border-b border-gray-100 dark:border-slate-800 pb-1.5 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5" /> 2. Production Weights & Shift Output
                  </span>
                  <span className="text-[9px] font-bold text-amber-600 dark:text-amber-400">
                    * Marked fields are mandatory
                  </span>
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-700 dark:text-gray-300 uppercase flex items-center justify-between">
                      <span className="flex items-center gap-1">
                        <span>Target Total (Kg)</span>
                        <span className="text-red-500 font-black">*</span>
                      </span>
                      <span className="text-[8px] font-bold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 px-1.5 py-0.5 rounded">Mandatory</span>
                    </label>
                    <input
                      type="number"
                      value={record.target === undefined || record.target === null || (record.target as any) === '' ? '' : record.target}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('target', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className={`w-full rounded-lg border px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden transition-colors ${
                        errors.target 
                          ? 'border-red-500 bg-red-50/20 dark:bg-red-950/20 focus:border-red-600' 
                          : 'border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 focus:border-[#0F4C81]'
                      }`}
                      placeholder="Required"
                    />
                    {errors.target && (
                      <p className="text-[9px] font-bold text-red-600 dark:text-red-400">{errors.target}</p>
                    )}
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-700 dark:text-gray-300 uppercase flex items-center justify-between">
                      <span className="flex items-center gap-1">
                        <span>Shift A (Kg)</span>
                        <span className="text-red-500 font-black">*</span>
                      </span>
                      <span className="text-[8px] font-bold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 px-1.5 py-0.5 rounded">Mandatory</span>
                    </label>
                    <input
                      type="number"
                      value={record.shiftA === undefined || record.shiftA === null || (record.shiftA as any) === '' ? '' : record.shiftA}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('shiftA', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className={`w-full rounded-lg border px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden transition-colors ${
                        errors.shiftA 
                          ? 'border-red-500 bg-red-50/20 dark:bg-red-950/20 focus:border-red-600' 
                          : 'border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 focus:border-[#0F4C81]'
                      }`}
                      placeholder="Required"
                    />
                    {errors.shiftA && (
                      <p className="text-[9px] font-bold text-red-600 dark:text-red-400">{errors.shiftA}</p>
                    )}
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-700 dark:text-gray-300 uppercase flex items-center justify-between">
                      <span className="flex items-center gap-1">
                        <span>Shift B (Kg)</span>
                        <span className="text-red-500 font-black">*</span>
                      </span>
                      <span className="text-[8px] font-bold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 px-1.5 py-0.5 rounded">Mandatory</span>
                    </label>
                    <input
                      type="number"
                      value={record.shiftB === undefined || record.shiftB === null || (record.shiftB as any) === '' ? '' : record.shiftB}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('shiftB', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className={`w-full rounded-lg border px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden transition-colors ${
                        errors.shiftB 
                          ? 'border-red-500 bg-red-50/20 dark:bg-red-950/20 focus:border-red-600' 
                          : 'border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 focus:border-[#0F4C81]'
                      }`}
                      placeholder="Required"
                    />
                    {errors.shiftB && (
                      <p className="text-[9px] font-bold text-red-600 dark:text-red-400">{errors.shiftB}</p>
                    )}
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-700 dark:text-gray-300 uppercase flex items-center justify-between">
                      <span className="flex items-center gap-1">
                        <span>Shift C (Kg)</span>
                        <span className="text-red-500 font-black">*</span>
                      </span>
                      <span className="text-[8px] font-bold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 px-1.5 py-0.5 rounded">Mandatory</span>
                    </label>
                    <input
                      type="number"
                      value={record.shiftC === undefined || record.shiftC === null || (record.shiftC as any) === '' ? '' : record.shiftC}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('shiftC', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className={`w-full rounded-lg border px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden transition-colors ${
                        errors.shiftC 
                          ? 'border-red-500 bg-red-50/20 dark:bg-red-950/20 focus:border-red-600' 
                          : 'border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 focus:border-[#0F4C81]'
                      }`}
                      placeholder="Required"
                    />
                    {errors.shiftC && (
                      <p className="text-[9px] font-bold text-red-600 dark:text-red-400">{errors.shiftC}</p>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-[#0F4C81] dark:text-blue-400 uppercase flex items-center justify-between">
                      <span>Total Production</span>
                      <span className="text-[8px] text-blue-600 dark:text-blue-400 font-normal">(Shift A+B+C)</span>
                    </label>
                    <input
                      type="number"
                      value={record.totalProduction ?? totalProduction}
                      readOnly
                      className="w-full rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-950/30 px-3 py-1.5 text-xs font-mono font-bold text-[#0F4C81] dark:text-blue-300 outline-hidden"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase flex items-center justify-between">
                      <span>Target Bulk</span>
                      <span className="text-[8px] text-blue-600 dark:text-blue-400 font-normal">(Running Bulk × Avg)</span>
                    </label>
                    <input
                      type="number"
                      value={record.targetBulk ?? targetBulk}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-gray-700 dark:text-slate-200 outline-hidden"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase flex items-center justify-between">
                      <span>Bulk Prod.</span>
                      <span className="text-[8px] text-emerald-600 dark:text-emerald-400 font-normal">(Total - Sample)</span>
                    </label>
                    <input
                      type="number"
                      value={record.bulkProd ?? bulkProd}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-gray-700 dark:text-slate-200 outline-hidden"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Sample Prod.</label>
                    <input
                      type="number"
                      value={record.sampleProd === undefined || record.sampleProd === null || (record.sampleProd as any) === '' ? '' : record.sampleProd}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('sampleProd', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                </div>
              </div>

              {/* SECTION 3: MACHINES & PERFORMANCE (Running Bulk, Running Sample, Idle Mc, Machine Utilization, Idle Mc %, Prod. Loss For Sample, Idle Production, Efficiency, Pro Per Mc, Production Loss For Eff, Capacity Utilization) */}
              <div className="rounded-xl border border-gray-100 dark:border-slate-800 bg-gray-50/50 dark:bg-slate-800/20 p-4 space-y-3">
                <h4 className="font-sans text-[11px] font-black text-amber-700 dark:text-amber-400 uppercase tracking-widest border-b border-gray-100 dark:border-slate-800 pb-1.5 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Cpu className="h-3.5 w-3.5" /> 3. Machine Capacity, Utilization & Efficiency
                  </span>
                  <span className="text-[9px] font-bold text-gray-400 lowercase">
                    {totalM} total machines in unit configuration
                  </span>
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-700 dark:text-gray-300 uppercase flex items-center justify-between">
                      <span className="flex items-center gap-1">
                        <span>Running Bulk (Mc)</span>
                        <span className="text-red-500 font-black">*</span>
                      </span>
                      <span className="text-[8px] font-bold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 px-1.5 py-0.5 rounded">Mandatory</span>
                    </label>
                    <input
                      type="number"
                      value={record.runningBulk === undefined || record.runningBulk === null || (record.runningBulk as any) === '' ? '' : record.runningBulk}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('runningBulk', val === '' ? undefined : (parseInt(val) || 0));
                      }}
                      className={`w-full rounded-lg border px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden transition-colors ${
                        errors.runningBulk 
                          ? 'border-red-500 bg-red-50/20 dark:bg-red-950/20 focus:border-red-600' 
                          : 'border-emerald-200 dark:border-emerald-800 bg-white dark:bg-slate-800 focus:border-[#0F4C81]'
                      }`}
                      placeholder="Required"
                    />
                    {errors.runningBulk && (
                      <p className="text-[9px] font-bold text-red-600 dark:text-red-400">{errors.runningBulk}</p>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Running Sample</label>
                    <input
                      type="number"
                      value={record.runningSample === undefined || record.runningSample === null || (record.runningSample as any) === '' ? '' : record.runningSample}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('runningSample', val === '' ? undefined : (parseInt(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Idle Mc</label>
                    <input
                      type="number"
                      value={record.idleMc !== undefined ? record.idleMc : (record.idleMachine !== undefined ? record.idleMachine : idleMc)}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-gray-600 dark:text-slate-300 outline-hidden"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Machine Utilization</label>
                    <input
                      type="number"
                      value={record.machineUtilization ?? machineUtilization}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-indigo-600 dark:text-indigo-400 outline-hidden"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Idle Mc %</label>
                    <input
                      type="number"
                      value={record.idleMcPct !== undefined ? record.idleMcPct : (record.idleMachinePct !== undefined ? record.idleMachinePct : idleMcPct)}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-gray-600 dark:text-slate-300 outline-hidden"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase flex items-center justify-between">
                      <span>Prod. Loss For Sample</span>
                      <span className="text-[8px] text-amber-600 dark:text-amber-400 font-normal">Kg</span>
                    </label>
                    <input
                      type="number"
                      value={record.prodLossForSample ?? prodLossForSample}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-gray-600 dark:text-slate-300 outline-hidden"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase flex items-center justify-between">
                      <span>Idle Production</span>
                      <span className="text-[8px] text-gray-400 font-normal">Kg</span>
                    </label>
                    <input
                      type="number"
                      value={record.idleProduction ?? idleProduction}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-gray-600 dark:text-slate-300 outline-hidden"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase flex items-center justify-between">
                      <span>Efficiency</span>
                      <span className="text-[8px] text-emerald-600 dark:text-emerald-400 font-normal">%</span>
                    </label>
                    <input
                      type="number"
                      value={record.efficiency ?? efficiency}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400 outline-hidden"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Pro Per Mc</label>
                    <input
                      type="number"
                      value={record.proPerMc !== undefined ? record.proPerMc : (record.productionPerMachine !== undefined ? record.productionPerMachine : proPerMc)}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-gray-700 dark:text-slate-300 outline-hidden"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Production Loss For Eff</label>
                    <input
                      type="number"
                      value={record.productionLossForEff !== undefined ? record.productionLossForEff : (record.productionLossForEfficiency !== undefined ? record.productionLossForEfficiency : productionLossForEff)}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-gray-600 dark:text-slate-300 outline-hidden"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Capacity Utilization</label>
                    <input
                      type="number"
                      value={record.capacityUtilization ?? capacityUtilization}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-indigo-600 dark:text-indigo-400 outline-hidden"
                    />
                  </div>
                </div>
              </div>

              {/* SECTION 4: QUALITY, HOLD, SCRAP & SET CHANGE (Reject, Reject%, Hold, Hold%, Jhute/Cutpcs, Jhute/Cutpcs%, Set Change(Pcs)) */}
              <div className="rounded-xl border border-gray-100 dark:border-slate-800 bg-gray-50/50 dark:bg-slate-800/20 p-4 space-y-3">
                <h4 className="font-sans text-[11px] font-black text-rose-700 dark:text-rose-400 uppercase tracking-widest border-b border-gray-100 dark:border-slate-800 pb-1.5 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" /> 4. Quality Rejection, Hold, Jhute & Set Change
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Reject</label>
                    <input
                      type="number"
                      value={record.reject === undefined || record.reject === null || (record.reject as any) === '' ? '' : record.reject}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('reject', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Reject%</label>
                    <input
                      type="number"
                      value={record.rejectPct ?? rejectPct}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-rose-600 dark:text-rose-400 outline-hidden"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Hold</label>
                    <input
                      type="number"
                      value={record.hold === undefined || record.hold === null || (record.hold as any) === '' ? '' : record.hold}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('hold', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Hold%</label>
                    <input
                      type="number"
                      value={record.holdPct ?? holdPct}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-amber-600 dark:text-amber-400 outline-hidden"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Jhute/Cutpcs</label>
                    <input
                      type="number"
                      value={record.jhuteCutpcs === undefined || record.jhuteCutpcs === null || (record.jhuteCutpcs as any) === '' ? '' : record.jhuteCutpcs}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('jhuteCutpcs', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Jhute/Cutpcs%</label>
                    <input
                      type="number"
                      value={record.jhuteCutpcsPct ?? jhuteCutpcsPct}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-gray-600 dark:text-slate-300 outline-hidden"
                    />
                  </div>
                </div>
              </div>

              {/* SECTION 5: CONSUMABLES, NEEDLES, SINKERS, SET CHANGES & SPARE PARTS */}
              <div className="rounded-xl border border-gray-100 dark:border-slate-800 bg-gray-50/50 dark:bg-slate-800/20 p-4 space-y-4">
                <h4 className="font-sans text-[11px] font-black text-purple-700 dark:text-purple-400 uppercase tracking-widest border-b border-gray-100 dark:border-slate-800 pb-1.5 flex items-center gap-1.5">
                  <Wrench className="h-3.5 w-3.5" /> 5. Consumables, Needles, Sinkers & Spare Parts
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Needle Broken</label>
                    <input
                      type="number"
                      value={record.needleBroken === undefined || record.needleBroken === null || (record.needleBroken as any) === '' ? '' : record.needleBroken}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('needleBroken', val === '' ? undefined : (parseInt(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase flex items-center justify-between">
                      <span>Needle/Per Kg</span>
                      <span className="text-[8px] text-purple-600 dark:text-purple-400 font-normal">(Prod / Broken)</span>
                    </label>
                    <input
                      type="number"
                      value={record.needlePerKg ?? needlePerKg}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-purple-600 dark:text-purple-400 outline-hidden"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Sinker Broken</label>
                    <input
                      type="number"
                      value={record.sinkerBroken === undefined || record.sinkerBroken === null || (record.sinkerBroken as any) === '' ? '' : record.sinkerBroken}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('sinkerBroken', val === '' ? undefined : (parseInt(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase flex items-center justify-between">
                      <span>Sinker/Per Kg</span>
                      <span className="text-[8px] text-purple-600 dark:text-purple-400 font-normal">(Prod / Broken)</span>
                    </label>
                    <input
                      type="number"
                      value={record.sinkerPerKg ?? sinkerPerKg}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-purple-600 dark:text-purple-400 outline-hidden"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Oil Consumption</label>
                    <input
                      type="number"
                      value={record.oilConsumption === undefined || record.oilConsumption === null || (record.oilConsumption as any) === '' ? '' : record.oilConsumption}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('oilConsumption', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Belt Broken</label>
                    <input
                      type="number"
                      value={record.beltBroken === undefined || record.beltBroken === null || (record.beltBroken as any) === '' ? '' : record.beltBroken}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('beltBroken', val === '' ? undefined : (parseInt(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Set Change Needle(Pcs)</label>
                    <input
                      type="number"
                      value={record.setChangeNeedle === undefined || record.setChangeNeedle === null || (record.setChangeNeedle as any) === '' ? '' : record.setChangeNeedle}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('setChangeNeedle', val === '' ? undefined : (parseInt(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Set Change Sinker(Pcs)</label>
                    <input
                      type="number"
                      value={record.setChangeSinker === undefined || record.setChangeSinker === null || (record.setChangeSinker as any) === '' ? '' : record.setChangeSinker}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('setChangeSinker', val === '' ? undefined : (parseInt(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                </div>

                {/* Other Spare Parts Dynamic Multiple Entries with + Button */}
                <div className="rounded-lg border border-gray-200 dark:border-slate-700/60 bg-white/70 dark:bg-slate-800/40 p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-extrabold text-gray-600 dark:text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                      <span>Other Spare Parts (Multi-Item)</span>
                      <span className="text-[9px] font-normal text-gray-400 dark:text-gray-500">e.g. Bearing(60), Nozel(20)</span>
                    </label>
                    <button
                      type="button"
                      onClick={handleAddSparePart}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-[#0F4C81] dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 bg-blue-50 dark:bg-blue-900/30 hover:bg-blue-100 px-2.5 py-1 rounded-md transition-colors shadow-xs cursor-pointer"
                    >
                      <Plus className="h-3 w-3" /> Add Spare Part
                    </button>
                  </div>

                  <div className="space-y-2">
                    {sparePartsList.map((item, idx) => (
                      <div key={item.id} className="flex items-center gap-2">
                        <div className="flex-1">
                          <input
                            type="text"
                            value={item.name}
                            onChange={(e) => handleUpdateSparePart(item.id, 'name', e.target.value)}
                            placeholder={`Spare Part #${idx + 1} Name (e.g. Bearing, Nozel)`}
                            className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                          />
                        </div>
                        <div className="w-28 sm:w-32">
                          <input
                            type="number"
                            value={item.qty === 0 || item.qty === '' ? '' : item.qty}
                            onChange={(e) => handleUpdateSparePart(item.id, 'qty', e.target.value === '' ? '' : (parseInt(e.target.value) || 0))}
                            placeholder="QTY"
                            className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                          />
                        </div>
                        <div className="flex items-center gap-1">
                          {idx === sparePartsList.length - 1 && (
                            <button
                              type="button"
                              onClick={handleAddSparePart}
                              title="Add Another Spare Part"
                              className="h-8 w-8 rounded-lg bg-blue-50 dark:bg-blue-900/40 text-[#0F4C81] dark:text-blue-300 hover:bg-blue-100 flex items-center justify-center transition-colors cursor-pointer"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {sparePartsList.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveSparePart(item.id)}
                              title="Remove Spare Part"
                              className="h-8 w-8 rounded-lg bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 hover:bg-rose-100 flex items-center justify-center transition-colors cursor-pointer"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Formatted Output / Sheet preview badge */}
                  {(liveSparePartsSummary.formattedName || liveSparePartsSummary.totalQty > 0 || record.otherSparePartsName || (record.otherSparePartsQty !== undefined && record.otherSparePartsQty > 0)) && (
                    <div className="mt-1.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[10px] bg-blue-50/60 dark:bg-slate-900/60 rounded-md px-2.5 py-1 text-gray-700 dark:text-slate-300 border border-blue-100 dark:border-slate-800">
                      <span className="font-mono truncate">
                        <strong className="text-gray-800 dark:text-slate-200">Ledger & Sheet format:</strong> {liveSparePartsSummary.formattedName || record.otherSparePartsName || 'None'}
                      </span>
                      <span className="font-mono font-bold text-[#0F4C81] dark:text-blue-400 whitespace-nowrap">
                        Total QTY: {liveSparePartsSummary.totalQty || record.otherSparePartsQty || 0}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* SECTION 6: MANPOWER ROSTER (Total Operator, Absent, Absent %) */}
              <div className="rounded-xl border border-gray-100 dark:border-slate-800 bg-gray-50/50 dark:bg-slate-800/20 p-4 space-y-3">
                <h4 className="font-sans text-[11px] font-black text-teal-700 dark:text-teal-400 uppercase tracking-widest border-b border-gray-100 dark:border-slate-800 pb-1.5 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5" /> 6. Manpower Roster & Attendance
                  </span>
                  <span className="text-[9px] font-bold text-amber-600 dark:text-amber-400">
                    * Total Operator is mandatory
                  </span>
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-700 dark:text-gray-300 uppercase flex items-center justify-between">
                      <span className="flex items-center gap-1">
                        <span>Total Operator</span>
                        <span className="text-red-500 font-black">*</span>
                      </span>
                      <span className="text-[8px] font-bold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 px-1.5 py-0.5 rounded">Mandatory</span>
                    </label>
                    <input
                      type="number"
                      value={record.totalOperator === undefined || record.totalOperator === null || (record.totalOperator as any) === '' ? '' : record.totalOperator}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('totalOperator', val === '' ? undefined : (parseInt(val) || 0));
                      }}
                      className={`w-full rounded-lg border px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden transition-colors ${
                        errors.totalOperator 
                          ? 'border-red-500 bg-red-50/20 dark:bg-red-950/20 focus:border-red-600' 
                          : 'border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 focus:border-[#0F4C81]'
                      }`}
                      placeholder="Required"
                    />
                    {errors.totalOperator && (
                      <p className="text-[9px] font-bold text-red-600 dark:text-red-400">{errors.totalOperator}</p>
                    )}
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Absent</label>
                    <input
                      type="number"
                      value={record.absent === undefined || record.absent === null || (record.absent as any) === '' ? '' : record.absent}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('absent', val === '' ? undefined : (parseInt(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Absent %</label>
                    <input
                      type="number"
                      value={record.absentPct ?? absentPct}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-teal-600 dark:text-teal-400 outline-hidden"
                    />
                  </div>
                </div>
              </div>
            </>
          ) : (
            /* ========================================================================= */
            /* SUB-CONTACT SPECIFIC FIELDS (Strict 23 Columns) */
            /* ========================================================================= */
            <>
              {/* SECTION 2: SUB-CONTRACT PRODUCTION & OUTPUT */}
              <div className="rounded-xl border border-gray-100 dark:border-slate-800 bg-gray-50/50 dark:bg-slate-800/20 p-4 space-y-3">
                <h4 className="font-sans text-[11px] font-black text-emerald-700 dark:text-emerald-400 uppercase tracking-widest border-b border-gray-100 dark:border-slate-800 pb-1.5 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5" /> 2. Sub-Contract Targets & Production Weights
                  </span>
                  <span className="text-[9px] font-bold text-amber-600 dark:text-amber-400">
                    * Target Total is mandatory
                  </span>
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-700 dark:text-gray-300 uppercase flex items-center justify-between">
                      <span className="flex items-center gap-1">
                        <span>Target Total (Kg)</span>
                        <span className="text-red-500 font-black">*</span>
                      </span>
                      <span className="text-[8px] font-bold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 px-1.5 py-0.5 rounded">Mandatory</span>
                    </label>
                    <input
                      type="number"
                      value={record.target === undefined || record.target === null || (record.target as any) === '' ? '' : record.target}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('target', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className={`w-full rounded-lg border px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden transition-colors ${
                        errors.target 
                          ? 'border-red-500 bg-red-50/20 dark:bg-red-950/20 focus:border-red-600' 
                          : 'border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 focus:border-[#0F4C81]'
                      }`}
                      placeholder="Required"
                    />
                    {errors.target && (
                      <p className="text-[9px] font-bold text-red-600 dark:text-red-400">{errors.target}</p>
                    )}
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-[#0F4C81] dark:text-blue-400 uppercase">Total Production (Kg)</label>
                    <input
                      type="number"
                      value={record.totalProduction === undefined || record.totalProduction === null || (record.totalProduction as any) === '' ? '' : record.totalProduction}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('totalProduction', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-[#0F4C81] dark:text-blue-400 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Sample Prod. (Kg)</label>
                    <input
                      type="number"
                      value={record.sampleProd === undefined || record.sampleProd === null || (record.sampleProd as any) === '' ? '' : record.sampleProd}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('sampleProd', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase flex items-center justify-between">
                      <span>Bulk Prod. (Kg)</span>
                      <span className="text-[9px] text-gray-400 lowercase font-normal">auto</span>
                    </label>
                    <input
                      type="number"
                      value={record.bulkProd ?? bulkProd}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400 outline-hidden"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Production-Flat Knit (Kg)</label>
                    <input
                      type="number"
                      value={record.productionFlatKnit === undefined || record.productionFlatKnit === null || (record.productionFlatKnit as any) === '' ? '' : record.productionFlatKnit}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('productionFlatKnit', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase flex items-center justify-between">
                      <span>Achievment-Circular %</span>
                      <span className="text-[9px] text-gray-400 lowercase font-normal">auto</span>
                    </label>
                    <input
                      type="number"
                      value={record.achievmentCircular === undefined || record.achievmentCircular === null || (record.achievmentCircular as any) === '' ? '' : (record.achievmentCircular ?? achievmentCircular)}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('achievmentCircular', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">OTD</label>
                    <input
                      type="text"
                      value={record.otd ?? '100'}
                      onChange={(e) => onChange('otd', e.target.value)}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                      placeholder="e.g. 100 or 98.5%"
                    />
                  </div>
                </div>
              </div>

              {/* SECTION 3: SUB-CONTRACT LOGISTICS & OUTSIDE MILLS */}
              <div className="rounded-xl border border-gray-100 dark:border-slate-800 bg-gray-50/50 dark:bg-slate-800/20 p-4 space-y-3">
                <h4 className="font-sans text-[11px] font-black text-indigo-700 dark:text-indigo-400 uppercase tracking-widest border-b border-gray-100 dark:border-slate-800 pb-1.5 flex items-center gap-1.5">
                  <Truck className="h-3.5 w-3.5" /> 3. Sub-Contract Logistics, Factories & Machines
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Yarn Issued (Kg)</label>
                    <input
                      type="number"
                      value={record.yarnIssued === undefined || record.yarnIssued === null || (record.yarnIssued as any) === '' ? '' : record.yarnIssued}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('yarnIssued', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Total Running Factories</label>
                    <input
                      type="number"
                      value={
                        record.totalRunningFactories === undefined && record.runningFactories === undefined
                          ? ''
                          : (record.totalRunningFactories ?? record.runningFactories ?? '')
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('totalRunningFactories', val === '' ? undefined : (parseInt(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Running Machine</label>
                    <input
                      type="number"
                      value={record.runningMachine === undefined || record.runningMachine === null || (record.runningMachine as any) === '' ? '' : record.runningMachine}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('runningMachine', val === '' ? undefined : (parseInt(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Number Vehicles</label>
                    <input
                      type="number"
                      value={record.numberVehicles === undefined || record.numberVehicles === null || (record.numberVehicles as any) === '' ? '' : record.numberVehicles}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('numberVehicles', val === '' ? undefined : (parseInt(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Fabric Return (Kg)</label>
                    <input
                      type="number"
                      value={record.fabricReturn === undefined || record.fabricReturn === null || (record.fabricReturn as any) === '' ? '' : record.fabricReturn}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('fabricReturn', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                </div>
              </div>

              {/* SECTION 4: SUB-CONTRACT QUALITY & DEFECTS */}
              <div className="rounded-xl border border-gray-100 dark:border-slate-800 bg-gray-50/50 dark:bg-slate-800/20 p-4 space-y-3">
                <h4 className="font-sans text-[11px] font-black text-rose-700 dark:text-rose-400 uppercase tracking-widest border-b border-gray-100 dark:border-slate-800 pb-1.5 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" /> 4. Sub-Contract Quality, Hold, Reject & Jhute
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Hold (Kg)</label>
                    <input
                      type="number"
                      value={record.hold === undefined || record.hold === null || (record.hold as any) === '' ? '' : record.hold}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('hold', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-amber-600 dark:text-amber-400 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase flex items-center justify-between">
                      <span>Hold%</span>
                      <span className="text-[9px] text-gray-400 lowercase font-normal">auto</span>
                    </label>
                    <input
                      type="number"
                      value={record.holdPct ?? holdPct}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-amber-600 dark:text-amber-400 outline-hidden"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Reject (Kg)</label>
                    <input
                      type="number"
                      value={record.reject === undefined || record.reject === null || (record.reject as any) === '' ? '' : record.reject}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('reject', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-rose-600 dark:text-rose-400 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase flex items-center justify-between">
                      <span>Reject%</span>
                      <span className="text-[9px] text-gray-400 lowercase font-normal">auto</span>
                    </label>
                    <input
                      type="number"
                      value={record.rejectPct ?? rejectPct}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-rose-600 dark:text-rose-400 outline-hidden"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Jhute/Cut Pcs (Kg)</label>
                    <input
                      type="number"
                      value={record.jhuteCutpcs === undefined || record.jhuteCutpcs === null || (record.jhuteCutpcs as any) === '' ? '' : record.jhuteCutpcs}
                      onChange={(e) => {
                        const val = e.target.value;
                        onChange('jhuteCutpcs', val === '' ? undefined : (parseFloat(val) || 0));
                      }}
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-orange-600 dark:text-orange-400 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase flex items-center justify-between">
                      <span>Jhute/Cut Pcs%</span>
                      <span className="text-[9px] text-gray-400 lowercase font-normal">auto</span>
                    </label>
                    <input
                      type="number"
                      value={record.jhuteCutpcsPct ?? jhuteCutpcsPct}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-gray-600 dark:text-slate-300 outline-hidden"
                    />
                  </div>
                </div>
              </div>

              {/* SECTION 5: SUB-CONTRACT MANPOWER ROSTER */}
              <div className="rounded-xl border border-gray-100 dark:border-slate-800 bg-gray-50/50 dark:bg-slate-800/20 p-4 space-y-3">
                <h4 className="font-sans text-[11px] font-black text-teal-700 dark:text-teal-400 uppercase tracking-widest border-b border-gray-100 dark:border-slate-800 pb-1.5 flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5" /> 5. Manpower & Attendance
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Total Manpower</label>
                    <input
                      type="number"
                      value={record.totalOperator === 0 || record.totalOperator === undefined ? '' : record.totalOperator}
                      onChange={(e) => onChange('totalOperator', e.target.value === '' ? 0 : (parseInt(e.target.value) || 0))}
                      placeholder="0"
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase">Absent</label>
                    <input
                      type="number"
                      value={record.absent === 0 || record.absent === undefined ? '' : record.absent}
                      onChange={(e) => onChange('absent', e.target.value === '' ? 0 : (parseInt(e.target.value) || 0))}
                      placeholder="0"
                      className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-mono font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold text-gray-500 uppercase flex items-center justify-between">
                      <span>Absent %</span>
                      <span className="text-[9px] text-gray-400 lowercase font-normal">auto</span>
                    </label>
                    <input
                      type="number"
                      value={record.absentPct ?? absentPct}
                      readOnly
                      className="w-full rounded-lg border border-gray-100 dark:border-slate-800 bg-gray-100/70 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-mono font-bold text-teal-600 dark:text-teal-400 outline-hidden"
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {/* SECTION 7: REMARKS (Remarks) */}
          <div className="space-y-1 rounded-xl border border-gray-100 dark:border-slate-800 p-4 bg-gray-50/50 dark:bg-slate-800/10">
            <label className="text-[10px] font-black uppercase text-[#0F4C81] dark:text-blue-300 block mb-1">
              Remarks (Shift Handover & Production Notes)
            </label>
            <textarea
              value={record.remarks ?? ''}
              onChange={(e) => onChange('remarks', e.target.value)}
              rows={2}
              className="w-full rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs font-bold text-gray-800 dark:text-slate-100 outline-hidden focus:border-[#0F4C81]"
              placeholder="Record shift updates, raw material arrivals, technical downtime notes..."
            />
          </div>

          {/* Display errors if any */}
          {Object.keys(errors).length > 0 && (
            <div className="rounded-xl border border-red-100 bg-red-50 p-3 text-[10px] font-bold text-red-600 space-y-0.5">
              {Object.values(errors).map((err, idx) => (
                <div key={idx}>• {err}</div>
              ))}
            </div>
          )}

          {/* Form Action Buttons */}
          <div className="flex flex-col sm:flex-row items-center justify-end gap-2 border-t border-gray-100 dark:border-slate-800 pt-3">
            <button
              type="button"
              onClick={onClose}
              className="w-full sm:w-auto inline-flex items-center justify-center rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-gray-50 text-gray-700 dark:text-slate-200 px-5 py-2 text-xs font-bold transition-all cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className={`w-full sm:w-auto inline-flex items-center justify-center rounded-xl px-6 py-2 text-xs font-bold transition-all shadow-sm cursor-pointer text-white ${
                isEdit
                  ? 'bg-amber-600 hover:bg-amber-700'
                  : 'bg-[#0F4C81] hover:bg-[#0b3861]'
              }`}
            >
              {submitLabel || (isEdit ? 'Update & Save Record' : 'Create Entry')}
            </button>
          </div>

        </form>
      </div>
    </div>
  );
}
