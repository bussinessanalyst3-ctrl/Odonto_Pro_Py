export const NO_PROFESSIONALS_MESSAGE =
  'No hay profesionales cargados. Registre un odontólogo en Equipo y Accesos.';

export const PROFESSIONAL_SELECT_PLACEHOLDER = 'Seleccione profesional';

export interface ProfessionalLikeUser {
  id?: string;
  organizationId?: string | null;
  roleId?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  professionalLicense?: string | null;
  status?: string | null;
}

export interface UserBranchLinkLike {
  userId?: string | null;
  branchId?: string | null;
}

/**
 * Criterio único de profesional de la salud:
 * rol ODONTOLOGO o matrícula profesional (professionalLicense) no vacía.
 */
export function isHealthProfessional(
  user: ProfessionalLikeUser | null | undefined
): boolean {
  if (!user) return false;
  if (user.roleId === 'ODONTOLOGO') return true;
  return (
    typeof user.professionalLicense === 'string' &&
    user.professionalLicense.trim().length > 0
  );
}

/**
 * Devuelve el nombre del usuario anteponiendo "Dr(a)." únicamente si cumple
 * el criterio de profesional de la salud. Para usuarios no profesionales
 * (ej. registros históricos asignados a un admin) devuelve el nombre sin prefijo.
 */
export function formatProfessionalName(
  user: ProfessionalLikeUser | null | undefined,
  options?: { lastNameOnly?: boolean; fallback?: string }
): string {
  const fallback = options?.fallback ?? '';
  if (!user) return fallback;
  const rawName = options?.lastNameOnly
    ? String(user.lastName || user.firstName || '').trim()
    : `${user.firstName || ''} ${user.lastName || ''}`.trim();
  const baseName = rawName.replace(/\s+/g, ' ').trim();
  if (!baseName) return fallback;

  const prefixRegex = /^(dr\(a\)\.?|dra\.?|dr\.?)\s+/i;
  let stripped = baseName;
  const prefixes: string[] = [];
  while (prefixRegex.test(stripped)) {
    const match = stripped.match(prefixRegex);
    if (!match) break;
    prefixes.push(match[1].toLowerCase());
    stripped = stripped.slice(match[0].length).trim();
  }
  if (!stripped) return fallback;

  if (prefixes.length > 0) {
    const specific = [...prefixes]
      .reverse()
      .find((p) => p.startsWith('dra') || (p.startsWith('dr') && !p.includes('(a)')));
    if (specific) {
      return specific.startsWith('dra') ? `Dra. ${stripped}` : `Dr. ${stripped}`;
    }
    return `Dr(a). ${stripped}`;
  }

  return isHealthProfessional(user) ? `Dr(a). ${stripped}` : stripped;
}

/**
 * Etiqueta para <option> en selectores de profesional de la salud.
 * Solo agrega la matrícula entre paréntesis cuando existe.
 */
export function formatProfessionalOptionLabel(user: ProfessionalLikeUser): string {
  const name = formatProfessionalName(user);
  const license =
    typeof user.professionalLicense === 'string'
      ? user.professionalLicense.trim()
      : '';
  return license ? `${name} (${license})` : name;
}

/**
 * Filtra únicamente usuarios activos que son profesionales de la salud.
 */
export function getActiveHealthProfessionals<T extends ProfessionalLikeUser>(
  users: T[] | null | undefined
): T[] {
  return (users || []).filter(
    (u) => Boolean(u) && u.status !== 'INACTIVE' && isHealthProfessional(u)
  );
}

/**
 * Filtra profesionales de la salud activos acotados a la clínica activa y,
 * cuando existen asignaciones explícitas en la sucursal seleccionada, prioriza
 * los profesionales de esa sucursal (si ninguno está mapeado a la sucursal,
 * conserva los profesionales activos de la clínica para no vaciar el selector).
 */
export function getActiveHealthProfessionalsForScope<T extends ProfessionalLikeUser>(
  users: T[] | null | undefined,
  scope?: {
    organizationId?: string | null;
    branchId?: string | null;
    userBranches?: UserBranchLinkLike[] | null;
  }
): T[] {
  const orgId = scope?.organizationId ? String(scope.organizationId).trim() : '';
  const active = getActiveHealthProfessionals(users).filter((u) => {
    if (!orgId) return true;
    if (!u.organizationId) return true;
    return String(u.organizationId) === orgId;
  });

  const branchId = scope?.branchId ? String(scope.branchId).trim() : '';
  const links = scope?.userBranches || [];
  if (!branchId || links.length === 0) {
    return active;
  }

  const branchUserIds = new Set(
    links
      .filter((ub) => ub && String(ub.branchId || '') === branchId && ub.userId)
      .map((ub) => String(ub.userId))
  );

  if (branchUserIds.size === 0) {
    return active;
  }

  const branchScoped = active.filter((u) => u.id && branchUserIds.has(String(u.id)));
  return branchScoped.length > 0 ? branchScoped : active;
}

/**
 * Regla unificada de profesional por defecto para formularios clínicos y comerciales:
 * 1) En edición: respeta siempre el profesional guardado sin reasignarlo.
 * 2) Si el usuario actual es un profesional de la salud activo en el listado: se preselecciona a sí mismo (editable).
 * 3) Si la clínica/sucursal tiene un único profesional activo: lo preselecciona (visible y editable).
 * 4) En cualquier otro caso (0 o 2+ profesionales y actor no profesional): inicia vacío ("").
 */
export function resolveDefaultProfessionalId(params: {
  professionals: ProfessionalLikeUser[];
  currentUserId?: string | null;
  existingProfessionalId?: string | null;
  isEditing?: boolean;
}): string {
  if (params.isEditing) {
    return params.existingProfessionalId ? String(params.existingProfessionalId) : '';
  }

  const activeList = (params.professionals || []).filter(
    (p) => Boolean(p?.id) && p.status !== 'INACTIVE' && isHealthProfessional(p)
  );

  const actorId = params.currentUserId ? String(params.currentUserId).trim() : '';
  if (actorId && activeList.some((p) => String(p.id) === actorId)) {
    return actorId;
  }

  if (activeList.length === 1 && activeList[0]?.id) {
    return String(activeList[0].id);
  }

  return '';
}
