/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { UserRecord } from '../types';
import { getUnitConfigs } from './unitStore';

export const ALL_FACTORY_FLOORS: string[] = [
  'EKL',
  'EFL',
  'EFL-2',
  'Auto Stripe',
  'EFL-Extension',
  'ESL-Extension',
  'ESL-EXT-2',
  'Sub-Contact'
];

/**
 * Normalizes floor names across spelling / hyphen / case variations
 */
export const normalizeFloorKey = (floor: string): string => {
  if (!floor) return '';
  const clean = floor.trim().toLowerCase().replace(/[-\s_]/g, '');
  if (clean === 'ekl') return 'EKL';
  if (clean === 'efl') return 'EFL';
  if (clean === 'efl2') return 'EFL-2';
  if (clean === 'autostripe') return 'Auto Stripe';
  if (clean === 'extension' || clean === 'eflextension' || clean === 'eflext' || clean === 'eflextn') return 'EFL-Extension';
  if (clean === 'eslextension' || clean === 'eslext' || clean === 'eslextn' || clean === 'esl') return 'ESL-Extension';
  if (clean === 'eslext2' || clean === 'eslextension2' || clean === 'eslext1' || clean === 'eslextension1') return 'ESL-EXT-2';
  if (clean === 'subcontact' || clean === 'sub' || clean === 'subcontract') return 'Sub-Contact';

  // Check configured units directly from unitStore (avoiding circular call into getAllFactoryFloors)
  try {
    const configs = getUnitConfigs();
    const configMatch = configs.find(
      c => c.unitName && c.unitName.trim().toLowerCase().replace(/[-\s_]/g, '') === clean
    );
    if (configMatch) return configMatch.unitName.trim();
  } catch {}

  const staticMatch = ALL_FACTORY_FLOORS.find(
    f => f.toLowerCase().replace(/[-\s_]/g, '') === clean
  );
  if (staticMatch) return staticMatch;

  return floor.trim();
};

/**
 * Returns dynamic list of all factory floors including custom units added in Settings
 */
export const getAllFactoryFloors = (): string[] => {
  try {
    const configs = getUnitConfigs();
    const configNames = configs.map(c => c.unitName?.trim()).filter(Boolean) as string[];
    const seenClean = new Set<string>();
    const result: string[] = [];

    [...ALL_FACTORY_FLOORS, ...configNames].forEach(name => {
      const canonical = normalizeFloorKey(name);
      const cleanKey = canonical.toLowerCase().replace(/[-\s_]/g, '');
      if (cleanKey && !seenClean.has(cleanKey)) {
        seenClean.add(cleanKey);
        result.push(canonical);
      }
    });

    return result;
  } catch {
    return [...ALL_FACTORY_FLOORS];
  }
};

/**
 * Super-Admin Check: ONLY Md. Raihan Hossain Antu is the master super-admin.
 * Raihan Hossain Antu can visit or modify all sections without restriction.
 * Without Antu, no admin user can access any module or field that is not explicitly assigned to them.
 */
export const isAntuSuperAdmin = (user: UserRecord | null | undefined): boolean => {
  if (!user) return false;
  const uid = (user.uid || '').trim().toLowerCase().replace(/[\s-_]/g, '');
  const name = (user.userName || '').trim().toLowerCase();
  const email = (user.email || '').trim().toLowerCase();
  return (
    uid === 'raihan' ||
    uid === 'ekl001' ||
    name === 'superadmin' ||
    name.includes('raihan') ||
    name.includes('antu') ||
    email.includes('raihan') ||
    email.includes('antu')
  );
};

/**
 * Checks whether a specific module or sub-tab is permitted to be viewed or visited by the user.
 * - Raihan Hossain Antu can visit all modules and sections unconditionally.
 * - Any other user (including Admin users): if that module is not assigned in allowedTabs,
 *   do not show that module and do not allow them to visit it.
 */
export const isPageAllowedForUser = (user: UserRecord | null | undefined, tabName: string): boolean => {
  if (!user) return false;
  if (isAntuSuperAdmin(user)) return true;

  // If user has specific allowedTabs configured:
  if (user.allowedTabs && Array.isArray(user.allowedTabs) && user.allowedTabs.length > 0) {
    if (user.allowedTabs.includes(tabName)) return true;

    // Parent group aliases when navigating to grouped views:
    if (
      (tabName === 'Order OTD Status' || tabName === 'Plan Order Followup') &&
      (user.allowedTabs.includes('Team Leader OTD Status') ||
       user.allowedTabs.includes('Buyerwise OTD Status') ||
       user.allowedTabs.includes('Orderwise OTD Status') ||
       user.allowedTabs.includes('Order OTD Status') ||
       user.allowedTabs.includes('Plan Order Followup'))
    ) {
      return true;
    }

    if (
      tabName === 'Knitting Status' &&
      (user.allowedTabs.includes('Running Orders') ||
       user.allowedTabs.includes('Textile Close By PMC') ||
       user.allowedTabs.includes('Grey Stock Summary') ||
       user.allowedTabs.includes('Grey Yarn Stock Summary') ||
       user.allowedTabs.includes('Knitting Status'))
    ) {
      return true;
    }

    if (
      (tabName === 'Grey Stock Summary' || tabName === 'Grey Yarn Stock Summary' || tabName === 'Grey Stock') &&
      (user.allowedTabs.includes('Grey Stock Summary') ||
       user.allowedTabs.includes('Grey Yarn Stock Summary') ||
       user.allowedTabs.includes('Grey Stock') ||
       user.allowedTabs.includes('Running Orders') ||
       user.allowedTabs.includes('Knitting Status'))
    ) {
      return true;
    }

    return false;
  }

  // If allowedTabs is not defined or empty on non-Antu user:
  // Admin-level system management tabs are strictly restricted to admin role
  if (
    tabName === 'User Management' ||
    tabName === 'Database Connection' ||
    tabName === 'Admin Panel' ||
    tabName === 'Settings'
  ) {
    return user.userType === 'Admin';
  }

  // Standard factory floor & analytics operations are accessible by default
  return true;
};

/**
 * Checks if a user has full write/edit access for a specific tab.
 * - Only Raihan Hossain Antu has universal write access.
 * - For other users (even Admins), tabPermissions or general permission must grant write access.
 */
export const hasUserWritePermissionForTab = (user: UserRecord | null | undefined, tabName: string): boolean => {
  if (!user) return false;
  if (isAntuSuperAdmin(user)) return true;

  if (user.tabPermissions && user.tabPermissions[tabName]) {
    if (user.tabPermissions[tabName] === 'Full Access') return true;
    if (user.tabPermissions[tabName] === 'View Only') return false;
    if (user.tabPermissions[tabName] === 'No Access') return false;
  }

  return user.permission === 'Read / Write';
};

/**
 * Returns the list of floor names a user is permitted to enter or modify data for.
 * - Only Raihan Hossain Antu has universal access to ALL factory floors.
 * - For any other user (including Admin), assigned units from the app are strictly enforced.
 */
export const getUserAllowedFloorsForEntry = (user: UserRecord | null | undefined): string[] => {
  if (!user) return [];
  const allFloors = getAllFactoryFloors();
  if (isAntuSuperAdmin(user)) {
    return allFloors;
  }
  
  // If user has specific assigned units, map and return them
  if (user.assignedUnits && Array.isArray(user.assignedUnits) && user.assignedUnits.length > 0) {
    const assignedNorm = user.assignedUnits.map(normalizeFloorKey).filter(Boolean);
    if (assignedNorm.some(u => u.toLowerCase() === 'all' || u.toLowerCase() === 'allunits')) {
      return allFloors;
    }

    const result: string[] = [];
    assignedNorm.forEach(u => {
      const match = allFloors.find(f => normalizeFloorKey(f) === normalizeFloorKey(u));
      const finalName = match || u;
      if (!result.includes(finalName)) {
        result.push(finalName);
      }
    });

    if (result.length > 0) return result;
  }
  
  return [];
};

/**
 * Checks if a user is authorized to enter or modify data for a specific floor.
 * - Only Raihan Hossain Antu is authorized for all floors unconditionally.
 * - Other users (including Admin) must have the floor in their assigned units.
 */
export const isUserAuthorizedForFloor = (user: UserRecord | null | undefined, floor: string): boolean => {
  if (!user) return false;
  if (isAntuSuperAdmin(user)) return true;
  
  const allowed = getUserAllowedFloorsForEntry(user);
  if (!allowed || allowed.length === 0) return false;
  
  const targetNorm = normalizeFloorKey(floor);
  return allowed.some(f => normalizeFloorKey(f) === targetNorm);
};

/**
 * Normalizes date string to YYYY-MM-DD format for reliable comparison.
 */
export const normalizeDateKey = (dateStr: string | null | undefined): string => {
  if (!dateStr) return '';
  const trimmed = String(dateStr).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;

  // Strip ordinal suffixes like 31st, 1st, 2nd, 3rd, 4th -> 31, 1, 2, 3, 4
  const cleanSuffix = trimmed.replace(/(\d+)(st|nd|rd|th)/gi, '$1');

  // Handle M/D/YYYY or MM/DD/YYYY or DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
  if (/^\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{4}$/.test(cleanSuffix)) {
    const parts = cleanSuffix.split(/[\/\-\.]/);
    const p0 = parseInt(parts[0], 10);
    const p1 = parseInt(parts[1], 10);
    const p2 = parseInt(parts[2], 10);
    // If first part > 12, assume DD/MM/YYYY
    let y = p2;
    let m = p0 > 12 ? p1 : p0;
    let d = p0 > 12 ? p0 : p1;
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  // Handle ISO strings (e.g. 2026-08-31T00:00:00.000Z)
  if (cleanSuffix.includes('T')) {
    const isoDate = cleanSuffix.split('T')[0];
    if (/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  }

  const d = new Date(cleanSuffix);
  if (!isNaN(d.getTime())) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  return trimmed;
};

/**
 * Checks if a ledger record with the same Date and Unit (Floor) already exists.
 * Returns the conflicting duplicate record if found, or undefined if no conflict.
 */
export const findDuplicateProductionRecord = (
  records: Array<{ id?: string; date?: string; floor?: string; unit?: string }>,
  date: string,
  floor: string,
  excludeId?: string
): { id?: string; date?: string; floor?: string; unit?: string } | undefined => {
  const normDate = normalizeDateKey(date);
  const normFloor = normalizeFloorKey(floor);

  if (!normDate || !normFloor) return undefined;

  return records.find(r => {
    if (excludeId && r.id === excludeId) return false;
    const rDateNorm = normalizeDateKey(r.date);
    const rFloorNorm = normalizeFloorKey(r.floor || r.unit || '');
    return rDateNorm === normDate && rFloorNorm === normFloor;
  });
};

