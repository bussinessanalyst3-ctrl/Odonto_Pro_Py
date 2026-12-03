import { formatProfessionalOptionLabel } from './healthProfessional.ts';

export interface SearchableComboboxOption {
  value: string;
  label: string;
  code?: string;
  secondaryText?: string;
  rightText?: string;
  category?: string;
  searchKeywords?: string;
  disabled?: boolean;
  isRecent?: boolean;
}

export interface PreparedComboboxOption extends SearchableComboboxOption {
  normalizedSearch: string;
  normalizedCategory: string;
  recentRank: number;
}

export interface ComboboxFilterResult {
  items: PreparedComboboxOption[];
  totalMatched: number;
  hasMore: boolean;
}

export const DEFAULT_COMBOBOX_MAX_RESULTS = 50;

/**
 * Normaliza texto para búsqueda insensible a mayúsculas, tildes y espacios múltiples.
 */
export function normalizeSearchText(input: unknown): string {
  return String(input ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/(\d+)er(os?|as?)\b/g, '$1r$2')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pre-normaliza las opciones una sola vez para filtrar miles de registros en memoria sin latencia.
 */
export function prepareComboboxOptions(
  options: SearchableComboboxOption[],
  recentIds?: string[]
): PreparedComboboxOption[] {
  const recentRankMap = new Map<string, number>();
  if (Array.isArray(recentIds)) {
    recentIds.forEach((id, idx) => {
      if (id && !recentRankMap.has(id)) {
        recentRankMap.set(id, idx);
      }
    });
  }

  return options.map((opt) => {
    const rank = recentRankMap.has(opt.value) ? recentRankMap.get(opt.value)! : Number.MAX_SAFE_INTEGER;
    const combined = [
      opt.code,
      opt.label,
      opt.category,
      opt.secondaryText,
      opt.searchKeywords,
    ]
      .filter(Boolean)
      .join(' ');

    return {
      ...opt,
      isRecent: rank < Number.MAX_SAFE_INTEGER || Boolean(opt.isRecent),
      recentRank: rank,
      normalizedSearch: normalizeSearchText(combined),
      normalizedCategory: normalizeSearchText(opt.category || ''),
    };
  });
}

/**
 * Filtra opciones por múltiples palabras en cualquier orden (sin tildes ni mayúsculas),
 * combinable con filtro rápido de categoría y tope visible explícito (sin recortes ocultos).
 */
export function filterComboboxOptions(
  prepared: PreparedComboboxOption[],
  rawQuery: string,
  categoryFilter: string = 'TODAS',
  maxResults: number = DEFAULT_COMBOBOX_MAX_RESULTS
): ComboboxFilterResult {
  const normQuery = normalizeSearchText(rawQuery);
  const tokens = normQuery ? normQuery.split(' ').filter(Boolean) : [];
  const normCat = categoryFilter && categoryFilter !== 'TODAS' ? normalizeSearchText(categoryFilter) : '';

  const matched: PreparedComboboxOption[] = [];

  for (let i = 0; i < prepared.length; i++) {
    const opt = prepared[i];
    if (normCat && opt.normalizedCategory !== normCat) {
      continue;
    }
    if (tokens.length > 0) {
      let allMatch = true;
      for (let t = 0; t < tokens.length; t++) {
        if (!opt.normalizedSearch.includes(tokens[t])) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;
    }
    matched.push(opt);
  }

  // Cuando el buscador está vacío, priorizar los últimos usados primero manteniendo el orden natural del resto
  if (tokens.length === 0) {
    matched.sort((a, b) => {
      if (a.recentRank !== b.recentRank) {
        return a.recentRank - b.recentRank;
      }
      return 0;
    });
  }

  const safeLimit = Math.max(1, maxResults);
  const totalMatched = matched.length;
  const hasMore = totalMatched > safeLimit;

  return {
    items: hasMore ? matched.slice(0, safeLimit) : matched,
    totalMatched,
    hasMore,
  };
}

export function extractOptionCategories(options: SearchableComboboxOption[]): string[] {
  const seen = new Map<string, string>();
  for (const opt of options) {
    const raw = String(opt.category || '').trim();
    if (!raw) continue;
    const key = normalizeSearchText(raw);
    if (!seen.has(key)) {
      seen.set(key, raw);
    }
  }
  return Array.from(seen.values());
}

export function formatPygCompact(amount: number | null | undefined): string {
  const safe = Number.isFinite(Number(amount)) ? Math.round(Number(amount)) : 0;
  return `₲ ${safe.toLocaleString('es-PY')}`;
}

export function buildServiceComboboxOptions(
  services: any[],
  opts?: { includeInactiveId?: string | null }
): SearchableComboboxOption[] {
  const includeInactiveId = opts?.includeInactiveId || null;
  return (services || [])
    .filter((s) => {
      if (!s) return false;
      const isInactive = String(s.status || 'ACTIVE').toUpperCase() === 'INACTIVE';
      if (s.deletedAt) return s.id === includeInactiveId;
      return !isInactive || s.id === includeInactiveId;
    })
    .map((s) => {
      const category = String(s.category || 'General').trim() || 'General';
      const duration = Number(s.defaultDurationMin) > 0 ? Number(s.defaultDurationMin) : 30;
      const isInactive = String(s.status || 'ACTIVE').toUpperCase() === 'INACTIVE';
      const code = String(s.code || '').trim() || undefined;
      return {
        value: s.id,
        code,
        label: `${String(s.name || 'Servicio sin nombre')}${isInactive ? ' (Inactivo)' : ''}`,
        category,
        secondaryText: `${category} · ${duration} min`,
        rightText: formatPygCompact(s.basePrice),
        searchKeywords: [code, category, s.description, isInactive ? 'inactivo' : ''].filter(Boolean).join(' '),
      };
    });
}

export function buildPatientComboboxOptions(patients: any[]): SearchableComboboxOption[] {
  return (patients || [])
    .filter((p) => Boolean(p && p.id))
    .map((p) => {
      const fullName = `${p.firstName || ''} ${p.lastName || ''}`.trim() || 'Paciente sin nombre';
      const doc = String(p.documentNumber || '').trim();
      const docDigits = doc.replace(/\D/g, '');
      const phone = String(p.phone || '').trim();
      const phoneDigits = phone.replace(/\D/g, '');
      const code = String(p.patientCode || '').trim() || undefined;
      const secondaryParts = [
        doc ? `C.I. ${doc}` : null,
        phone || null,
        p.insuranceMemberNumber ? `Carnet ${p.insuranceMemberNumber}` : null,
      ].filter(Boolean);

      return {
        value: p.id,
        code,
        label: fullName,
        secondaryText: secondaryParts.join(' · ') || 'Sin documento registrado',
        searchKeywords: [
          p.firstName,
          p.lastName,
          doc,
          docDigits,
          code,
          phone,
          phoneDigits,
          p.city,
          p.insuranceMemberNumber,
        ]
          .filter(Boolean)
          .join(' '),
      };
    });
}

export function buildProfessionalComboboxOptions(professionals: any[]): SearchableComboboxOption[] {
  return (professionals || [])
    .filter((u) => Boolean(u && u.id))
    .map((u) => {
      const fullLabel = formatProfessionalOptionLabel(u);
      const specialty = String(u.specialty || '').trim();
      const license = String(u.licenseNumber || '').trim();
      const secondaryParts = [
        specialty || (u.roleId === 'ODONTOLOGO' ? 'Odontología' : 'Profesional de salud'),
        license ? `Reg. ${license}` : null,
      ].filter(Boolean);

      return {
        value: u.id,
        label: fullLabel,
        secondaryText: secondaryParts.join(' · '),
        searchKeywords: [u.firstName, u.lastName, specialty, license, u.email].filter(Boolean).join(' '),
      };
    });
}

export function buildPendingTreatmentComboboxOptions(
  treatments: any[],
  patients: any[]
): SearchableComboboxOption[] {
  const patientMap = new Map<string, any>((patients || []).map((p) => [p.id, p]));
  return (treatments || [])
    .filter((t) => Boolean(t && t.id && (Number(t.balanceDue) || 0) > 0 && t.status !== 'CANCELADO'))
    .map((t) => {
      const pat = patientMap.get(t.patientId);
      const patName = pat ? `${pat.firstName || ''} ${pat.lastName || ''}`.trim() : 'Paciente';
      const code = String(t.treatmentCode || '').trim() || undefined;
      return {
        value: t.id,
        code,
        label: String(t.title || 'Tratamiento pendiente'),
        secondaryText: `${patName}${pat?.documentNumber ? ` · C.I. ${pat.documentNumber}` : ''}`,
        rightText: `Saldo ${formatPygCompact(t.balanceDue)}`,
        searchKeywords: [code, patName, pat?.documentNumber, pat?.patientCode, t.title].filter(Boolean).join(' '),
      };
    });
}

function toTimestamp(value: unknown): number {
  if (!value) return 0;
  const ts = new Date(value as string | number | Date).getTime();
  return Number.isFinite(ts) ? ts : 0;
}

export function getRecentServiceIdsFromSnapshot(
  snapshot: { treatments?: any[]; appointments?: any[]; quoteItems?: any[] },
  limit: number = 8
): string[] {
  const entries: Array<{ id: string; ts: number }> = [];
  for (const t of snapshot.treatments || []) {
    if (t?.serviceId) entries.push({ id: t.serviceId, ts: toTimestamp(t.updatedAt || t.createdAt) });
  }
  for (const a of snapshot.appointments || []) {
    if (a?.serviceId) entries.push({ id: a.serviceId, ts: toTimestamp(a.updatedAt || a.createdAt) });
  }
  entries.sort((a, b) => b.ts - a.ts);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (!seen.has(e.id)) {
      seen.add(e.id);
      unique.push(e.id);
      if (unique.length >= limit) break;
    }
  }
  return unique;
}

export function getRecentPatientIdsFromSnapshot(
  snapshot: { appointments?: any[]; treatments?: any[]; quotes?: any[]; payments?: any[] },
  limit: number = 8
): string[] {
  const entries: Array<{ id: string; ts: number }> = [];
  for (const a of snapshot.appointments || []) {
    if (a?.patientId) entries.push({ id: a.patientId, ts: toTimestamp(a.updatedAt || a.createdAt) });
  }
  for (const t of snapshot.treatments || []) {
    if (t?.patientId) entries.push({ id: t.patientId, ts: toTimestamp(t.updatedAt || t.createdAt) });
  }
  for (const q of snapshot.quotes || []) {
    if (q?.patientId) entries.push({ id: q.patientId, ts: toTimestamp(q.updatedAt || q.createdAt) });
  }
  for (const p of snapshot.payments || []) {
    if (p?.patientId) entries.push({ id: p.patientId, ts: toTimestamp(p.paymentDate || p.createdAt) });
  }
  entries.sort((a, b) => b.ts - a.ts);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (!seen.has(e.id)) {
      seen.add(e.id);
      unique.push(e.id);
      if (unique.length >= limit) break;
    }
  }
  return unique;
}
