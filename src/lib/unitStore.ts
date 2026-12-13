/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface UnitThresholdConfig {
  id: string;
  unitName: string;
  productionCapacity: number; // Target KG / Capacity
  avgProdPerMachine: number;  // Avg Prod / Machine (Kg)
  totalMachine: number;       // Total Machines
}

export const INITIAL_UNIT_CONFIGS: UnitThresholdConfig[] = [
  { id: 'unit-ekl', unitName: 'EKL', productionCapacity: 6350, totalMachine: 29, avgProdPerMachine: 230 },
  { id: 'unit-efl', unitName: 'EFL', productionCapacity: 16140, totalMachine: 66, avgProdPerMachine: 230 },
  { id: 'unit-efl-2', unitName: 'EFL-2', productionCapacity: 12320, totalMachine: 43, avgProdPerMachine: 280 },
  { id: 'unit-auto-stripe', unitName: 'Auto Stripe', productionCapacity: 1000, totalMachine: 10, avgProdPerMachine: 120 },
  { id: 'unit-efl-extension', unitName: 'EFL-Extension', productionCapacity: 6620, totalMachine: 38, avgProdPerMachine: 180 },
  { id: 'unit-esl-extension', unitName: 'ESL-Extension', productionCapacity: 7570, totalMachine: 36, avgProdPerMachine: 200 },
  { id: 'unit-esl-ext-1-1791352049849', unitName: 'ESL-EXT-2', productionCapacity: 4200, totalMachine: 18, avgProdPerMachine: 233.33 }
];

const UNIT_STORAGE_KEY = 'knitprod_unit_configs';

export function getUnitConfigs(): UnitThresholdConfig[] {
  if (typeof window === 'undefined') return INITIAL_UNIT_CONFIGS;
  try {
    const raw = localStorage.getItem(UNIT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        // Sanitize any outdated cached EKL count of 30 to the correct 29, and legacy ESL-EXT-1 -> ESL-EXT-2
        return parsed.map((item: UnitThresholdConfig) => {
          const clean = (item.unitName || '').trim().toLowerCase().replace(/[-_\s]+/g, '');
          if (clean === 'ekl') {
            return { ...item, totalMachine: 29 };
          }
          if (clean === 'eslext1' || clean === 'eslextension1') {
            return { ...item, unitName: 'ESL-EXT-2' };
          }
          return item;
        });
      }
    }
  } catch (err) {
    console.warn('Error reading unit configs from storage:', err);
  }
  return INITIAL_UNIT_CONFIGS;
}

export function saveUnitConfigs(configs: UnitThresholdConfig[]): void {
  if (typeof window === 'undefined') return;
  try {
    const sanitized = configs.map(c => {
      const clean = (c.unitName || '').trim().toLowerCase().replace(/[-_\s]+/g, '');
      if (clean === 'ekl') return { ...c, totalMachine: 29 };
      if (clean === 'eslext1' || clean === 'eslextension1') return { ...c, unitName: 'ESL-EXT-2' };
      return c;
    });
    localStorage.setItem(UNIT_STORAGE_KEY, JSON.stringify(sanitized));
    setTimeout(() => {
      try {
        window.dispatchEvent(new CustomEvent('unit_configs_updated', { detail: sanitized }));
      } catch {}
    }, 0);
  } catch (err) {
    console.warn('Error saving unit configs to storage:', err);
  }
}

export function getUnitConfigByName(unitName: string): UnitThresholdConfig | undefined {
  const configs = getUnitConfigs();
  const normalized = (unitName || '').trim().toLowerCase().replace(/[-_\s]+/g, '');
  if (!normalized) return undefined;

  const isEslExt2Key = (k: string) =>
    k === 'eslext2' || k === 'eslextension2' || k === 'eslext1' || k === 'eslextension1';

  return configs.find(u => {
    const configNorm = (u.unitName || '').toLowerCase().replace(/[-_\s]+/g, '');
    if (configNorm === normalized) return true;
    if (isEslExt2Key(normalized)) {
      return isEslExt2Key(configNorm);
    }
    if (isEslExt2Key(configNorm)) {
      return false;
    }
    if (normalized.includes('sub') && configNorm.includes('sub')) return true;
    if (normalized === 'autostripe' || normalized === 'auto') return configNorm.includes('stripe');
    if (normalized === 'eflextension' || normalized === 'eflext' || normalized === 'extension') return configNorm.includes('eflext');
    if (normalized === 'eslextension' || normalized === 'eslext' || normalized === 'esl') return configNorm === 'eslextension' || configNorm === 'eslext';
    return false;
  });
}

export function getTargetKgForUnit(unitName: string, defaultVal: number = 15000): number {
  const config = getUnitConfigByName(unitName);
  return config ? Number(config.productionCapacity) : defaultVal;
}

export function getTotalMachinesForUnit(unitName: string, defaultVal?: number): number {
  const normalized = (unitName || '').trim().toLowerCase();
  const clean = normalized.replace(/[-_\s]+/g, '');
  if (clean === 'ekl') return 29;

  const config = getUnitConfigByName(unitName);
  if (config && config.totalMachine !== undefined && config.totalMachine !== null) {
    const val = Number(config.totalMachine);
    if (!isNaN(val) && val > 0) return val;
  }
  if (defaultVal !== undefined && defaultVal > 0) return defaultVal;

  if (clean === 'efl') return 66;
  if (clean === 'efl2') return 43;
  if (clean.includes('stripe')) return 10;
  if (clean.includes('eflext') || clean === 'extension') return 38;
  if (clean === 'eslext2' || clean === 'eslextension2' || clean === 'eslext1' || clean === 'eslextension1') return 18;
  if (clean === 'eslext' || clean === 'eslextension') return 36;
  if (clean.includes('sub')) return 153;
  return 29;
}

export function getAvgProdPerMachineForUnit(unitName: string, defaultVal: number = 350): number {
  const config = getUnitConfigByName(unitName);
  if (config) {
    if (config.avgProdPerMachine > 0) return Number(config.avgProdPerMachine);
    if (config.totalMachine > 0 && config.productionCapacity > 0) {
      return Number((config.productionCapacity / config.totalMachine).toFixed(2));
    }
  }
  return defaultVal;
}

export function getProductionCapacityForUnit(unitName: string, defaultVal: number = 10000): number {
  const config = getUnitConfigByName(unitName);
  return config ? Number(config.productionCapacity) : defaultVal;
}

export function getInHouseTotalDailyCapacity(): number {
  const configs = getUnitConfigs();
  const inHouseConfigs = configs.filter(u => !u.unitName.toLowerCase().includes('sub'));
  const sum = inHouseConfigs.reduce((acc, u) => acc + (Number(u.productionCapacity) || 0), 0);
  return sum > 0 ? sum : 50000;
}

export function getEffectiveDailyCapacity(unitFilter?: string, activeFloors?: string[]): number {
  if (unitFilter && unitFilter !== 'all' && !unitFilter.toLowerCase().includes('in-house')) {
    return getProductionCapacityForUnit(unitFilter, 10000);
  }
  if (activeFloors && activeFloors.length > 0) {
    const distinctFloors = Array.from(new Set(activeFloors.filter(Boolean)));
    const sum = distinctFloors.reduce((acc, f) => acc + getProductionCapacityForUnit(f, 10000), 0);
    if (sum > 0) return sum;
  }
  return getInHouseTotalDailyCapacity();
}

