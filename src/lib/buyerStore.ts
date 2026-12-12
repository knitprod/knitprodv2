/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const DEFAULT_BUYERS: string[] = [
  'M&S',
  'G-Star',
  'Tommy Hilfiger',
  'Carhartt',
  'S.Oliver',
  'Varner',
  'Country Road',
  'Express',
  'Ralph Lauren',
  'Target Australia',
  'C&A',
  'Next',
  'Stanley Stella',
  'Calvin Klein',
  'J.Crew',
  'Puma',
  'Champion',
  'Klattermusen',
  'Bonds',
  'RAW-ASOS',
  'Lands End',
  'Obey'
];

const BUYER_STORAGE_KEY = 'knitprod_buyers';

let memoryBuyers: string[] | null = null;

export function normalizeBuyersList(input: any): string[] {
  const arr = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(',')
      : [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of arr) {
    let raw = '';
    if (typeof item === 'string') {
      raw = item;
    } else if (item && typeof item === 'object') {
      if (item.status === 'Inactive') continue;
      raw = String(item.buyer_name ?? item.buyerName ?? item.name ?? item.label ?? '');
    } else if (item !== null && item !== undefined) {
      raw = String(item);
    }
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      clean.push(trimmed);
    }
  }
  return clean;
}

export function getBuyers(): string[] {
  if (memoryBuyers && memoryBuyers.length > 0) {
    return [...memoryBuyers];
  }
  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem(BUYER_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const sanitized = normalizeBuyersList(parsed);
          if (sanitized.length > 0) {
            memoryBuyers = sanitized;
            // Self-heal if localStorage previously cached raw DB row objects
            if (parsed.some(item => typeof item !== 'string')) {
              try {
                localStorage.setItem(BUYER_STORAGE_KEY, JSON.stringify(sanitized));
              } catch {}
            }
            return [...sanitized];
          }
        }
      }
    } catch (e) {
      console.warn('Error reading buyers from localStorage:', e);
    }
  }
  memoryBuyers = [...DEFAULT_BUYERS];
  return [...DEFAULT_BUYERS];
}

export function saveBuyers(buyers: any[]): void {
  try {
    const sanitized = normalizeBuyersList(buyers);
    memoryBuyers = [...sanitized];
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(BUYER_STORAGE_KEY, JSON.stringify(sanitized));
      } catch (err) {
        console.warn('Error persisting buyers to localStorage:', err);
      }
      setTimeout(() => {
        try {
          window.dispatchEvent(new CustomEvent('buyers_updated', { detail: sanitized }));
        } catch {}
      }, 0);
    }
  } catch (e) {
    console.error('Failed to update buyers list', e);
  }
}

export function addBuyer(newBuyer: string): string[] {
  const trimmed = String(newBuyer || '').trim();
  if (!trimmed) return getBuyers();
  const current = getBuyers();
  if (!current.some(b => String(b).toLowerCase() === trimmed.toLowerCase())) {
    const updated = [...current, trimmed];
    saveBuyers(updated);
    return updated;
  }
  return current;
}

export function removeBuyer(buyerToRemove: string): string[] {
  const target = String(buyerToRemove || '').trim();
  const current = getBuyers();
  const updated = current.filter(b => b !== target);
  saveBuyers(updated);
  return updated;
}

export function renameBuyerInStore(oldName: string, newName: string): string[] {
  const trimmed = String(newName || '').trim();
  if (!trimmed || !oldName) return getBuyers();
  const current = getBuyers();
  const updated = current.map(b => b === oldName ? trimmed : b);
  saveBuyers(updated);
  return updated;
}

export function resetBuyersToDefault(): string[] {
  saveBuyers([...DEFAULT_BUYERS]);
  return [...DEFAULT_BUYERS];
}
