import express from 'express';
import crypto from 'crypto';
import {
  canManageRole,
  getUserEffectivePermissions,
  isSuperAdminRole,
  ROLE_HIERARCHY,
  SYSTEM_PERMISSION_MODULES,
} from '../../src/security/rbacHierarchy.ts';
import {
  ALL_SYSTEM_MODULE_IDS,
  normalizeModuleId,
} from '../../src/security/moduleCatalog.ts';
import { toAsuncionDateISO } from '../../src/utils/reportPeriod.ts';
import { STANDARD_SERVICES } from '../../src/db/seeds/paraguay-catalogs.ts';
import { createPbkdf2Hash, sanitizeUsersForClient } from '../crypto.ts';
import {
  actorHasDynamicPermission,
  getPgPool,
  getServerDbState,
  saveDatabaseState,
  saveDatabaseStateStrict,
} from '../stateStore.ts';
import {
  activeServerSessions,
  authenticateServerRequest,
  deleteUserSessionsFromDb,
  denyIfModuleNotAllowed,
  saveServerSessions,
  updateUserSessionsPermissionsVersion,
} from '../security.ts';

export function createAdminRouter(): express.Router {
  const router = express.Router();

  // GET /api/organizations
  router.get('/organizations', (req, res) => {
    const auth = authenticateServerRequest(req);
    if (!auth.authenticated || !auth.actor || !auth.user) {
      return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado' });
    }
    const serverDbState = getServerDbState();
    if (isSuperAdminRole(auth.user.roleId)) {
      return res.json(serverDbState.organizationsList);
    }
    const ownOrgs = (serverDbState.organizationsList || []).filter(
      (o: any) => o.id === auth.actor!.organizationId
    );
    return res.json(ownOrgs);
  });

  // POST /api/organizations - Exclusivo SUPER_ADMIN
  router.post('/organizations', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado' });
      }
      if (!isSuperAdminRole(auth.user.roleId)) {
        return res.status(403).json({
          error: '403 Prohibido: Solo el Super Administrador puede crear organizaciones.',
        });
      }

      const newOrg = req.body;
      if (!newOrg || !newOrg.name) {
        return res.status(400).json({ error: 'El nombre de la organización es obligatorio.' });
      }

      const serverDbState = getServerDbState();
      const id = newOrg.id || crypto.randomUUID();
      const createdOrg = {
        id,
        code: newOrg.code || `ORG-${newOrg.taxId ? newOrg.taxId.replace(/[^A-Za-z0-9]/g, '') : Date.now()}`,
        name: newOrg.name,
        legalName: newOrg.legalName || newOrg.name,
        taxId: newOrg.taxId || '80000000-1',
        countryCode: newOrg.countryCode || 'PRY',
        defaultCurrency: newOrg.defaultCurrency || 'PYG',
        timezone: newOrg.timezone || 'America/Asuncion',
        status: 'ACTIVE',
        phone: newOrg.phone || '+595 21 000 000',
        email: newOrg.email || 'contacto@clinica.com.py',
        address: newOrg.address || 'Asunción, Paraguay',
        primaryColor: newOrg.primaryColor || 'teal',
        logoUrl: newOrg.logoUrl,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      serverDbState.organizationsList.push(createdOrg);

      const defaultBranchId = crypto.randomUUID();
      const defaultBranch = {
        id: defaultBranchId,
        organizationId: id,
        code: 'SUC-01',
        name: `Casa Central - ${createdOrg.name}`,
        department: 'Capital',
        city: 'Asunción',
        neighborhood: 'Centro',
        address: createdOrg.address,
        phone: createdOrg.phone,
        whatsapp: createdOrg.phone,
        email: createdOrg.email,
        openingTime: '07:30',
        closingTime: '19:30',
        status: 'ACTIVE',
        isMain: true,
        operatingHours: 'Lun a Vie 08:00 - 18:00, Sáb 08:00 - 12:00',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      serverDbState.data.branches.push(defaultBranch);

      const defaultBranchSettings = {
        id: crypto.randomUUID(),
        branchId: defaultBranchId,
        allowOnlineBooking: true,
        requireDocumentId: true,
        enableWaitlist: true,
        maxOverbookingSlots: 0,
        reminderChannels: ['WHATSAPP', 'EMAIL'],
        defaultAppointmentDurationMinutes: 30,
        cancellationNoticeHours: 24,
        requireDepositForSpecialties: false,
        depositAmountPyg: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      serverDbState.data.branchSettings.push(defaultBranchSettings);

      const nowIso = new Date().toISOString();
      const seededServices = STANDARD_SERVICES.map((svc) => ({
        id: crypto.randomUUID(),
        organizationId: id,
        category: svc.category,
        code: svc.code,
        name: svc.name,
        description: svc.description,
        defaultDurationMin: svc.defaultDurationMin,
        basePrice: svc.basePrice,
        status: 'ACTIVE',
        createdAt: nowIso,
        updatedAt: nowIso,
      }));
      if (!Array.isArray(serverDbState.data.services)) {
        serverDbState.data.services = [];
      }
      serverDbState.data.services.push(...seededServices);

      await saveDatabaseState({
        upserts: {
          organizationsList: [createdOrg],
          branches: [defaultBranch],
          branchSettings: [defaultBranchSettings],
          services: seededServices,
        },
      });
      return res.status(201).json(createdOrg);
    } catch (err) {
      return next(err);
    }
  });

  // PUT /api/organizations/:id
  router.put('/organizations/:id', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.user || !auth.actor) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado' });
      }

      const { id } = req.params;
      const isSuperAdmin = isSuperAdminRole(auth.user.roleId);
      if (!isSuperAdmin && (auth.actor.organizationId !== id || auth.actor.role !== 'ADMIN_ORGANIZACION')) {
        return res.status(403).json({
          error: '403 Prohibido: No tiene autorización para modificar esta organización.',
        });
      }

      const serverDbState = getServerDbState();
      const idx = serverDbState.organizationsList.findIndex((o) => o.id === id);
      if (idx < 0) {
        return res.status(404).json({ error: 'Organización no encontrada.' });
      }

      const updates = { ...(req.body || {}) };
      delete updates.id;
      if (!isSuperAdmin) {
        delete updates.status;
        delete updates.deletedAt;
      }

      serverDbState.organizationsList[idx] = {
        ...serverDbState.organizationsList[idx],
        ...updates,
        updatedAt: new Date().toISOString(),
      };

      if (serverDbState.data.organization?.id === id) {
        serverDbState.data.organization = { ...serverDbState.organizationsList[idx] };
      }

      await saveDatabaseState({
        upserts: { organizationsList: [serverDbState.organizationsList[idx]] },
        activeOrganizationId: serverDbState.data.organization?.id,
      });
      return res.json(serverDbState.organizationsList[idx]);
    } catch (err) {
      return next(err);
    }
  });

  // DELETE /api/organizations/:id - Exclusivo SUPER_ADMIN
  router.delete('/organizations/:id', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado' });
      }
      if (!isSuperAdminRole(auth.user.roleId)) {
        return res.status(403).json({
          error: '403 Prohibido: Solo el Super Administrador puede dar de baja organizaciones.',
        });
      }

      const serverDbState = getServerDbState();
      const { id } = req.params;
      if (serverDbState.organizationsList.length <= 1) {
        return res.status(400).json({ error: 'No se puede eliminar la única organización registrada.' });
      }
      const idx = serverDbState.organizationsList.findIndex((o) => o.id === id);
      if (idx < 0) {
        return res.status(404).json({ error: 'Organización no encontrada.' });
      }

      serverDbState.organizationsList[idx].status = 'INACTIVE';
      serverDbState.organizationsList[idx].deletedAt = new Date().toISOString();

      if (serverDbState.data.organization?.id === id) {
        const active =
          serverDbState.organizationsList.find((o) => o.id !== id && o.status === 'ACTIVE') ||
          serverDbState.organizationsList[0];
        serverDbState.data.organization = active;
      }

      await saveDatabaseState({
        upserts: { organizationsList: [serverDbState.organizationsList[idx]] },
        activeOrganizationId: serverDbState.data.organization?.id,
      });
      return res.json({ success: true, message: 'Organización dada de baja correctamente.' });
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/users
  router.get('/users', (req, res) => {
    const auth = authenticateServerRequest(req);
    if (!auth.authenticated || !auth.user || !auth.actor) {
      return res.status(auth.statusCode || 401).json({
        error: auth.error || '401 No autorizado. Se requiere inicio de sesión.',
      });
    }
    if (denyIfModuleNotAllowed(auth, res, 'users', 'GET /api/users')) return;

    const serverDbState = getServerDbState();
    const roles = serverDbState.data?.roles || [];
    const isSuperAdmin = isSuperAdminRole(auth.user.roleId);
    if (!isSuperAdmin && !actorHasDynamicPermission(auth.actor, 'users.view', roles)) {
      return res.status(403).json({ error: '403 Prohibido: No posee permiso users.view.' });
    }

    const requestedOrgId =
      typeof req.query.organizationId === 'string' ? req.query.organizationId.trim() : '';
    const scopedOrgId = isSuperAdmin
      ? requestedOrgId || String(serverDbState.data.organization?.id || '')
      : auth.actor.organizationId;

    let list = serverDbState.data.users || [];
    if (scopedOrgId) {
      list = list.filter((u: any) => u.organizationId === scopedOrgId);
    }
    if (!isSuperAdmin) {
      list = list.filter((u: any) => !isSuperAdminRole(u.roleId));
    }

    return res.json(sanitizeUsersForClient(list));
  });

  // PUT /api/roles/:roleId/permissions - Actualización autoritativa de permisos de rol + propagación en vivo
  router.put('/roles/:roleId/permissions', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.user || !auth.actor) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado' });
      }
      if (!isSuperAdminRole(auth.user.roleId)) {
        return res.status(403).json({
          error: '403 Prohibido: Solo el Super Administrador puede modificar la matriz global de roles del sistema.',
        });
      }

      const roleId = String(req.params.roleId || '').trim();
      if (!roleId) {
        return res.status(400).json({ error: 'Debe indicar el rol a actualizar.' });
      }
      if (isSuperAdminRole(roleId)) {
        return res.status(403).json({
          error: '403 Prohibido: El rol SUPER_ADMIN es inmutable y no puede ser modificado.',
        });
      }

      const serverDbState = getServerDbState();
      const roleObj = (serverDbState.data?.roles || []).find((r: any) => r.id === roleId);
      if (!roleObj) {
        return res.status(404).json({ error: `Rol "${roleId}" no encontrado.` });
      }

      const validPermissionCodes = new Set<string>([
        ...SYSTEM_PERMISSION_MODULES.flatMap((m) => m.permissions.map((p) => p.code)),
        ...Object.values(ROLE_HIERARCHY).flatMap((r) => r.permissions),
      ]);

      const resetToDefaults = Boolean(req.body?.resetToDefaults);
      let nextPermissions: string[];
      if (resetToDefaults) {
        nextPermissions = [...(ROLE_HIERARCHY[roleId]?.permissions || [])];
      } else {
        if (!Array.isArray(req.body?.permissions)) {
          return res.status(400).json({ error: 'Debe enviar un arreglo "permissions" válido.' });
        }
        nextPermissions = Array.from(
          new Set(
            req.body.permissions
              .map((p: unknown) => String(p || '').trim())
              .filter((p: string) => Boolean(p) && p !== 'system.all' && validPermissionCodes.has(p))
          )
        );
      }

      const prevRolePermissions = Array.isArray(roleObj.permissions) ? [...roleObj.permissions] : [];
      const prevRoleUpdatedAt = roleObj.updatedAt;
      const nowIso = new Date().toISOString();

      roleObj.permissions = nextPermissions;
      roleObj.updatedAt = nowIso;

      // Incrementar permissionsVersion en todos los usuarios con este rol para replicar sin cerrar sesión
      const affectedUsers = (serverDbState.data.users || []).filter((u: any) => u.roleId === roleId);
      const prevUserSnapshots = affectedUsers.map((u: any) => ({
        user: u,
        permissionsVersion: u.permissionsVersion,
        updatedAt: u.updatedAt,
      }));
      for (const u of affectedUsers) {
        u.permissionsVersion = (Number(u.permissionsVersion) || 1) + 1;
        u.updatedAt = nowIso;
      }

      const roleAuditLog = {
        id: crypto.randomUUID(),
        organizationId: auth.user.organizationId || serverDbState.data.organization?.id,
        branchId: null,
        userId: auth.user.id,
        action: resetToDefaults ? 'ROLE_PERMISSIONS_RESET' : 'ROLE_PERMISSIONS_UPDATE',
        entity: 'ROLE_SECURITY',
        entityId: roleId,
        ipAddress: req.ip || '127.0.0.1',
        userAgent: req.headers['user-agent'] || 'Backend API',
        oldValues: { permissions: prevRolePermissions },
        newValues: { permissions: nextPermissions, affectedUsersCount: affectedUsers.length },
        description: `${resetToDefaults ? 'Restablecimiento' : 'Actualización'} de matriz de permisos del rol ${roleObj.name || roleId} (${nextPermissions.length} permisos activos, ${affectedUsers.length} usuario(s) notificado(s))`,
        createdAt: nowIso,
      };
      if (!Array.isArray(serverDbState.data.auditLogs)) {
        serverDbState.data.auditLogs = [];
      }
      serverDbState.data.auditLogs.unshift(roleAuditLog);

      const upsertsPayload: Record<string, any[]> = {
        roles: [roleObj],
        auditLogs: [roleAuditLog],
      };
      if (affectedUsers.length > 0) {
        upsertsPayload.users = affectedUsers;
      }

      let stateVersion: number;
      try {
        stateVersion = await saveDatabaseStateStrict({ upserts: upsertsPayload });
      } catch (persistErr) {
        roleObj.permissions = prevRolePermissions;
        roleObj.updatedAt = prevRoleUpdatedAt;
        for (const snap of prevUserSnapshots) {
          snap.user.permissionsVersion = snap.permissionsVersion;
          snap.user.updatedAt = snap.updatedAt;
        }
        serverDbState.data.auditLogs = serverDbState.data.auditLogs.filter((al: any) => al.id !== roleAuditLog.id);
        throw persistErr;
      }

      for (const u of affectedUsers) {
        await updateUserSessionsPermissionsVersion(u.id, u.permissionsVersion, u.roleId);
      }

      return res.json({
        success: true,
        role: roleObj,
        affectedUsersCount: affectedUsers.length,
        stateVersion,
        upserts: {
          roles: [roleObj],
          users: sanitizeUsersForClient(affectedUsers),
          auditLogs: [roleAuditLog],
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  // PUT /api/users/:id/permissions
  router.put('/users/:id/permissions', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.user || !auth.actor) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado' });
      }
      const serverDbState = getServerDbState();
      const roles = serverDbState.data?.roles || [];
      const { id } = req.params;
      const { overrides } = req.body || {};

      // Regla 1: Solo SUPER_ADMIN puede gestionar permisos de otros usuarios
      if (!isSuperAdminRole(auth.user.roleId)) {
        return res.status(403).json({
          error: '403 Prohibido: Solo el Super Administrador puede modificar permisos de usuarios.',
        });
      }

      const user = serverDbState.data.users?.find((u: any) => u.id === id);
      if (!user) {
        return res.status(404).json({ error: 'Usuario no encontrado.' });
      }

      // Regla 2: Nadie puede editar sus propios permisos
      if (user.id === auth.user.id) {
        return res.status(403).json({
          error: '403 Prohibido: Por seguridad, ningún usuario puede modificar sus propios permisos.',
        });
      }

      if (!overrides || typeof overrides !== 'object') {
        return res.status(400).json({ error: 'Debe enviar un objeto overrides válido.' });
      }

      const normalizeStringList = (val: unknown): string[] | undefined => {
        if (!Array.isArray(val)) return undefined;
        return Array.from(
          new Set(
            val
              .map((v) => String(v || '').trim())
              .filter(Boolean)
          )
        );
      };

      const nextCustomPermissions = normalizeStringList(overrides.customPermissions);
      const nextRevokedPermissions = normalizeStringList(overrides.revokedPermissions);
      const nextAssignedRestrictions = normalizeStringList(overrides.assignedRestrictions);
      const nextAllowedNavTabs = normalizeStringList(overrides.allowedNavTabs);

      // Regla 3: Un administrador no puede asignar permisos ni módulos que él mismo no posea
      const actorEffective = getUserEffectivePermissions(auth.user, roles);
      const actorAllowedTabsSet = new Set<string>(
        isSuperAdminRole(auth.user.roleId)
          ? ALL_SYSTEM_MODULE_IDS
          : (actorEffective.allowedNavTabs || [])
              .map((t) => normalizeModuleId(t))
              .filter((t): t is NonNullable<typeof t> => Boolean(t))
      );
      const actorEffectivePermsSet = new Set(actorEffective.effectivePermissions || []);
      const actorHasAllPerms = actorEffectivePermsSet.has('system.all');

      if (nextCustomPermissions) {
        for (const perm of nextCustomPermissions) {
          const actorOwnsPerm = actorHasAllPerms
            ? actorHasDynamicPermission(auth.actor, perm, roles)
            : actorEffectivePermsSet.has(perm) && actorHasDynamicPermission(auth.actor, perm, roles);
          if (!actorOwnsPerm) {
            return res.status(403).json({
              error: `403 Prohibido: No puede asignar el permiso "${perm}" porque su cuenta no lo posee.`,
            });
          }
        }
      }

      let normalizedNextAllowedNavTabs: string[] | undefined = nextAllowedNavTabs;
      if (nextAllowedNavTabs && nextAllowedNavTabs.length > 0) {
        const canonicalList: string[] = [];
        for (const tabId of nextAllowedNavTabs) {
          const canonical = normalizeModuleId(tabId);
          if (!canonical || !actorAllowedTabsSet.has(canonical)) {
            return res.status(403).json({
              error: `403 Prohibido: No puede asignar el módulo "${tabId}" porque su cuenta no lo posee.`,
            });
          }
          if (!canonicalList.includes(canonical)) {
            canonicalList.push(canonical);
          }
        }
        normalizedNextAllowedNavTabs = canonicalList;
      }

      const previousSnapshot = {
        customPermissions: Array.isArray(user.customPermissions) ? [...user.customPermissions] : [],
        revokedPermissions: Array.isArray(user.revokedPermissions) ? [...user.revokedPermissions] : [],
        assignedRestrictions: Array.isArray(user.assignedRestrictions) ? [...user.assignedRestrictions] : [],
        allowedNavTabs: Array.isArray(user.allowedNavTabs) ? [...user.allowedNavTabs] : [],
        permissionsVersion: Number(user.permissionsVersion) || 1,
        updatedAt: user.updatedAt,
      };

      const oldEffective = getUserEffectivePermissions(user, roles);
      const oldValues = {
        customPermissions: previousSnapshot.customPermissions,
        revokedPermissions: previousSnapshot.revokedPermissions,
        assignedRestrictions: previousSnapshot.assignedRestrictions,
        allowedNavTabs: previousSnapshot.allowedNavTabs,
        effectiveNavTabs: oldEffective.allowedNavTabs,
        permissionsVersion: previousSnapshot.permissionsVersion,
      };

      if (nextCustomPermissions !== undefined) {
        user.customPermissions = nextCustomPermissions;
      }
      if (nextRevokedPermissions !== undefined) {
        user.revokedPermissions = nextRevokedPermissions;
      }
      if (nextAssignedRestrictions !== undefined) {
        user.assignedRestrictions = nextAssignedRestrictions;
      }
      if (normalizedNextAllowedNavTabs !== undefined) {
        user.allowedNavTabs = normalizedNextAllowedNavTabs;
      }

      user.permissionsVersion = previousSnapshot.permissionsVersion + 1;
      user.updatedAt = new Date().toISOString();

      const newEffective = getUserEffectivePermissions(user, roles);
      const permAuditLog = {
        id: crypto.randomUUID(),
        organizationId: user.organizationId,
        branchId: null,
        userId: auth.user.id,
        action: 'USER_PERMISSIONS_OVERRIDE',
        entity: 'USER_SECURITY',
        entityId: id,
        ipAddress: req.ip || '127.0.0.1',
        userAgent: req.headers['user-agent'] || 'Backend API',
        oldValues,
        newValues: {
          customPermissions: user.customPermissions,
          revokedPermissions: user.revokedPermissions,
          assignedRestrictions: user.assignedRestrictions,
          allowedNavTabs: user.allowedNavTabs,
          effectiveNavTabs: newEffective.allowedNavTabs,
          permissionsVersion: user.permissionsVersion,
        },
        description: `Actualización de permisos de ${user.firstName} ${user.lastName} por ${auth.user.firstName} ${auth.user.lastName} (v${previousSnapshot.permissionsVersion} → v${user.permissionsVersion})`,
        createdAt: user.updatedAt,
      };

      if (!Array.isArray(serverDbState.data.auditLogs)) {
        serverDbState.data.auditLogs = [];
      }
      serverDbState.data.auditLogs.unshift(permAuditLog);

      let committedVersion: number;
      try {
        committedVersion = await saveDatabaseStateStrict({
          upserts: { users: [user], auditLogs: [permAuditLog] },
        });
      } catch (persistErr: any) {
        // Rollback exacto en memoria si falla PostgreSQL: nunca dejar cambios fantasmas ni reportar éxito falso
        user.customPermissions = previousSnapshot.customPermissions;
        user.revokedPermissions = previousSnapshot.revokedPermissions;
        user.assignedRestrictions = previousSnapshot.assignedRestrictions;
        user.allowedNavTabs = previousSnapshot.allowedNavTabs;
        user.permissionsVersion = previousSnapshot.permissionsVersion;
        user.updatedAt = previousSnapshot.updatedAt;
        serverDbState.data.auditLogs = serverDbState.data.auditLogs.filter(
          (al: any) => al.id !== permAuditLog.id
        );
        console.error('[Permissions] Error estricto al persistir en PostgreSQL:', persistErr?.message || persistErr);
        return res.status(500).json({
          error: 'No se pudieron guardar los permisos en la base de datos. Ningún cambio fue aplicado; intente nuevamente.',
        });
      }

      // Actualizar permissionsVersion en las sesiones activas (memoria y PostgreSQL) sin cerrar sesión
      await updateUserSessionsPermissionsVersion(user.id, user.permissionsVersion, user.roleId);

      const { passwordHash, passwordSalt, passwordIterations, ...safeUser } = user;
      return res.json({
        success: true,
        user: safeUser,
        auditLog: permAuditLog,
        permissionsVersion: user.permissionsVersion,
        stateVersion: committedVersion,
      });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/users/:id/reset-password - Restablecimiento administrativo seguro en servidor
  router.post('/users/:id/reset-password', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.user || !auth.actor) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'users', 'POST /api/users/:id/reset-password')) return;

      const serverDbState = getServerDbState();
      const { id } = req.params;
      const newPassword = String(req.body?.newPassword || '').trim();
      if (newPassword.length < 8) {
        return res.status(400).json({ error: 'La contraseña debe tener un mínimo de 8 caracteres.' });
      }

      const user = serverDbState.data.users?.find((u: any) => u.id === id);
      if (!user) {
        return res.status(404).json({ error: 'Usuario no encontrado.' });
      }

      const roles = serverDbState.data?.roles || [];
      const isSuperAdmin = isSuperAdminRole(auth.user.roleId);
      if (!isSuperAdmin) {
        if (user.organizationId !== auth.actor.organizationId) {
          return res.status(404).json({ error: 'Usuario no encontrado.' });
        }
        if (
          !actorHasDynamicPermission(auth.actor, 'users.reset_password', roles) &&
          !actorHasDynamicPermission(auth.actor, 'users.update', roles) &&
          !actorHasDynamicPermission(auth.actor, 'roles.manage', roles)
        ) {
          return res.status(403).json({ error: '403 Prohibido: No posee permiso users.reset_password.' });
        }
        if (isSuperAdminRole(user.roleId)) {
          return res.status(403).json({
            error: '403 Prohibido: El Super Administrador está estrictamente protegido y no puede ser restablecido.',
          });
        }
        if (user.id !== auth.user.id && !canManageRole(auth.actor.role, user.roleId)) {
          return res.status(403).json({
            error: `403 Prohibido: Jerarquía insuficiente para restablecer la contraseña de un ${user.roleId}.`,
          });
        }
        if (auth.actor.role === 'ADMIN_SUCURSAL' && (auth.actor.allowedBranchIds || []).length > 0) {
          const targetBranchIds = (serverDbState.data.userBranches || [])
            .filter((ub: any) => ub.userId === user.id)
            .map((ub: any) => ub.branchId);
          const sharesBranch =
            targetBranchIds.length === 0 ||
            targetBranchIds.some((bid: string) => auth.actor!.allowedBranchIds.includes(bid));
          if (!sharesBranch) {
            return res.status(403).json({
              error: '403 Prohibido: Solo puede restablecer contraseñas de usuarios de sus sucursales asignadas.',
            });
          }
        }
      }

      const prevUserState = {
        passwordHash: user.passwordHash,
        passwordSalt: user.passwordSalt,
        passwordIterations: user.passwordIterations,
        sessionRevokedAt: user.sessionRevokedAt,
        permissionsVersion: user.permissionsVersion,
        updatedAt: user.updatedAt,
      };

      const hashRecord = createPbkdf2Hash(newPassword, 100000);
      const now = new Date().toISOString();
      user.passwordHash = hashRecord.hash;
      user.passwordSalt = hashRecord.salt;
      user.passwordIterations = hashRecord.iterations;
      user.sessionRevokedAt = now;
      user.permissionsVersion = (user.permissionsVersion || 0) + 1;
      user.updatedAt = now;

      const resetAuditLog = {
        id: crypto.randomUUID(),
        organizationId: user.organizationId,
        branchId: null,
        userId: auth.user.id,
        action: 'ADMIN_PASSWORD_RESET',
        entity: 'USER_AUTH',
        entityId: id,
        ipAddress: req.ip || '127.0.0.1',
        userAgent: req.headers['user-agent'] || 'Backend API',
        oldValues: null,
        newValues: { updatedAt: now, sessionsRevoked: true },
        description: `Restablecimiento administrativo PBKDF2 de contraseña y revocación de sesiones para ${user.firstName} ${user.lastName}`,
        createdAt: now,
      };
      serverDbState.data.auditLogs.unshift(resetAuditLog);

      try {
        await saveDatabaseStateStrict({ upserts: { users: [user], auditLogs: [resetAuditLog] } });
      } catch (persistErr) {
        user.passwordHash = prevUserState.passwordHash;
        user.passwordSalt = prevUserState.passwordSalt;
        user.passwordIterations = prevUserState.passwordIterations;
        user.sessionRevokedAt = prevUserState.sessionRevokedAt;
        user.permissionsVersion = prevUserState.permissionsVersion;
        user.updatedAt = prevUserState.updatedAt;
        serverDbState.data.auditLogs = serverDbState.data.auditLogs.filter((al: any) => al.id !== resetAuditLog.id);
        throw persistErr;
      }

      for (const [token, sess] of activeServerSessions.entries()) {
        if (sess.userId === id) {
          activeServerSessions.delete(token);
        }
      }
      deleteUserSessionsFromDb(id);
      saveServerSessions();

      return res.json({
        success: true,
        revokedAt: now,
        message: `Contraseña actualizada y sesiones revocadas para ${user.firstName} ${user.lastName}.`,
      });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/users/:id/revoke-sessions
  router.post('/users/:id/revoke-sessions', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.user || !auth.actor) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'users', 'POST /api/users/:id/revoke-sessions')) return;

      const serverDbState = getServerDbState();
      const roles = serverDbState.data?.roles || [];
      const { id } = req.params;
      const user = serverDbState.data.users?.find((u: any) => u.id === id);
      if (!user) {
        return res.status(404).json({ error: 'Usuario no encontrado.' });
      }

      const isSuperAdmin = isSuperAdminRole(auth.user.roleId);
      if (!isSuperAdmin) {
        if (user.organizationId !== auth.actor.organizationId) {
          return res.status(404).json({ error: 'Usuario no encontrado.' });
        }
        if (
          !actorHasDynamicPermission(auth.actor, 'users.revoke_sessions', roles) &&
          !actorHasDynamicPermission(auth.actor, 'users.update', roles) &&
          !actorHasDynamicPermission(auth.actor, 'roles.manage', roles)
        ) {
          return res.status(403).json({ error: '403 Prohibido: Permiso insuficiente para revocar sesiones.' });
        }
        if (isSuperAdminRole(user.roleId)) {
          return res.status(403).json({ error: '403 Prohibido: No se pueden revocar las sesiones del Super Administrador.' });
        }
        if (!canManageRole(auth.actor.role, user.roleId)) {
          return res.status(403).json({
            error: `403 Prohibido: Jerarquía insuficiente para revocar sesiones de ${user.roleId}.`,
          });
        }
        if (auth.actor.role === 'ADMIN_SUCURSAL' && (auth.actor.allowedBranchIds || []).length > 0) {
          const targetBranchIds = (serverDbState.data.userBranches || [])
            .filter((ub: any) => ub.userId === user.id)
            .map((ub: any) => ub.branchId);
          const sharesBranch =
            targetBranchIds.length === 0 ||
            targetBranchIds.some((bid: string) => auth.actor!.allowedBranchIds.includes(bid));
          if (!sharesBranch) {
            return res.status(403).json({
              error: '403 Prohibido: Solo puede revocar sesiones de usuarios de sus sucursales asignadas.',
            });
          }
        }
      }

      const prevRevokedAt = user.sessionRevokedAt;
      const prevPermVer = user.permissionsVersion;
      const now = new Date().toISOString();
      user.sessionRevokedAt = now;
      user.permissionsVersion = (user.permissionsVersion || 0) + 1;

      const revokeAuditLog = {
        id: crypto.randomUUID(),
        organizationId: user.organizationId,
        branchId: null,
        userId: auth.user.id,
        action: 'SESSION_REVOCATION',
        entity: 'USER_SESSION',
        entityId: id,
        ipAddress: req.ip || '127.0.0.1',
        userAgent: req.headers['user-agent'] || 'Backend API',
        oldValues: null,
        newValues: { revokedAt: now, userId: id },
        description: `Revocación backend forzosa de sesiones para ${user.firstName} ${user.lastName}`,
        createdAt: now,
      };
      serverDbState.data.auditLogs.unshift(revokeAuditLog);

      try {
        await saveDatabaseStateStrict({ upserts: { users: [user], auditLogs: [revokeAuditLog] } });
      } catch (persistErr) {
        user.sessionRevokedAt = prevRevokedAt;
        user.permissionsVersion = prevPermVer;
        serverDbState.data.auditLogs = serverDbState.data.auditLogs.filter((al: any) => al.id !== revokeAuditLog.id);
        throw persistErr;
      }

      for (const [token, sess] of activeServerSessions.entries()) {
        if (sess.userId === id) {
          activeServerSessions.delete(token);
        }
      }
      deleteUserSessionsFromDb(id);
      saveServerSessions();

      return res.json({ success: true, revokedAt: now });
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/audit-logs - Bitácora paginada, filtrable y aislada por tenant/sucursal
  router.get('/audit-logs', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.user || !auth.actor) {
        return res.status(auth.statusCode || 401).json({
          error: auth.error || '401 No autorizado: Se requiere sesión autenticada.',
        });
      }
      if (denyIfModuleNotAllowed(auth, res, 'audit', 'GET /api/audit-logs')) return;

      const serverDbState = getServerDbState();
      const roles = serverDbState.data?.roles || [];
      const isSuperAdmin = isSuperAdminRole(auth.user.roleId);
      const canViewAll = isSuperAdmin || actorHasDynamicPermission(auth.actor, 'audit.view', roles);
      const canViewOwnBranch = actorHasDynamicPermission(auth.actor, 'audit.view_own_branch', roles);

      if (!canViewAll && !canViewOwnBranch) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización (audit.view) para consultar la bitácora de auditoría.',
        });
      }

      const rawLimit = Number.parseInt(String(req.query.limit ?? '50'), 10);
      const rawOffset = Number.parseInt(String(req.query.offset ?? '0'), 10);
      const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 500) : 50;
      const offset = Number.isFinite(rawOffset) ? Math.max(rawOffset, 0) : 0;

      const action = typeof req.query.action === 'string' && req.query.action !== 'ALL' ? req.query.action.trim() : '';
      const entity = typeof req.query.entity === 'string' && req.query.entity !== 'ALL' ? req.query.entity.trim() : '';
      const branchId = typeof req.query.branchId === 'string' ? req.query.branchId.trim() : '';
      const userId = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const requestedOrgId = typeof req.query.organizationId === 'string' ? req.query.organizationId.trim() : '';
      const rawDateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
      const rawDateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
      const dateFrom = /^\d{4}-\d{2}-\d{2}$/.test(rawDateFrom) ? rawDateFrom : '';
      const dateTo = /^\d{4}-\d{2}-\d{2}$/.test(rawDateTo) ? rawDateTo : '';

      const allowedBranches = auth.actor.allowedBranchIds || [];
      if (!canViewAll && branchId && !allowedBranches.includes(branchId)) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para consultar eventos de auditoría de otra sucursal.',
        });
      }

      const scopedOrgId = isSuperAdmin
        ? requestedOrgId || String(serverDbState.data.organization?.id || '')
        : auth.actor.organizationId;
      const pgPool = getPgPool();

      if (pgPool) {
        try {
          const conditions: string[] = [];
          const params: any[] = [];
          const pushParam = (val: any) => {
            params.push(val);
            return `$${params.length}`;
          };

          if (scopedOrgId) {
            conditions.push(`al.organization_id = ${pushParam(scopedOrgId)}::uuid`);
          }
          if (!canViewAll) {
            if (allowedBranches.length > 0) {
              conditions.push(`(al.branch_id IS NULL OR al.branch_id = ANY(${pushParam(allowedBranches)}::uuid[]))`);
            } else {
              conditions.push(`al.branch_id IS NULL`);
            }
          }
          if (branchId) {
            conditions.push(`al.branch_id = ${pushParam(branchId)}::uuid`);
          }
          if (userId) {
            conditions.push(`al.user_id = ${pushParam(userId)}::uuid`);
          }
          if (action) {
            conditions.push(`al.action = ${pushParam(action)}`);
          }
          if (entity) {
            conditions.push(`al.entity = ${pushParam(entity)}`);
          }
          if (dateFrom) {
            conditions.push(`(al.created_at AT TIME ZONE 'America/Asuncion')::date >= ${pushParam(dateFrom)}::date`);
          }
          if (dateTo) {
            conditions.push(`(al.created_at AT TIME ZONE 'America/Asuncion')::date <= ${pushParam(dateTo)}::date`);
          }
          if (search) {
            const p = pushParam(`%${search}%`);
            conditions.push(
              `(COALESCE(al.description, '') ILIKE ${p} OR COALESCE(al.ip_address, '') ILIKE ${p} OR COALESCE(al.entity, '') ILIKE ${p} OR COALESCE(al.action, '') ILIKE ${p} OR COALESCE(u.first_name || ' ' || u.last_name, '') ILIKE ${p})`
            );
          }

          const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
          const limitPlaceholder = pushParam(limit);
          const offsetPlaceholder = pushParam(offset);

          const [rowsRes, countRes] = await Promise.all([
            pgPool.query(
              `SELECT al.*
               FROM audit_logs al
               LEFT JOIN users u ON al.user_id = u.id
               ${whereClause}
               ORDER BY al.created_at DESC
               LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
              params
            ),
            pgPool.query(
              `SELECT
                 COUNT(*)::int AS total,
                 COUNT(*) FILTER (WHERE al.action = 'READ_SENSITIVE' OR al.entity = 'CLINICAL_RECORD')::int AS sensitive_count,
                 COUNT(*) FILTER (WHERE al.action IN ('CASH_MOVEMENT', 'CLOSE_CASH_REGISTER', 'PAYMENT_ANNUL') OR al.entity = 'PAYMENT')::int AS financial_count,
                 COUNT(DISTINCT al.ip_address) FILTER (WHERE al.ip_address IS NOT NULL AND al.ip_address <> '')::int AS unique_ips
               FROM audit_logs al
               LEFT JOIN users u ON al.user_id = u.id
               ${whereClause}`,
              params.slice(0, params.length - 2)
            ),
          ]);

          const logs = rowsRes.rows.map((r: any) => ({
            id: r.id,
            organizationId: r.organization_id,
            branchId: r.branch_id,
            userId: r.user_id,
            action: r.action,
            entity: r.entity,
            entityId: r.entity_id,
            ipAddress: r.ip_address,
            userAgent: r.user_agent,
            oldValues: r.old_values,
            newValues: r.new_values,
            description: r.description,
            createdAt: r.created_at,
          }));
          const agg = countRes.rows[0] || {};
          const total = Number(agg.total || 0);

          return res.json({
            logs,
            total,
            limit,
            offset,
            hasMore: offset + logs.length < total,
            stats: {
              sensitiveAccessesCount: Number(agg.sensitive_count || 0),
              financialOperationsCount: Number(agg.financial_count || 0),
              uniqueIpsCount: Number(agg.unique_ips || 0),
            },
          });
        } catch (pgErr: any) {
          console.error('[AuditLogs PG] Fallback a memoria tras error SQL:', pgErr?.message);
        }
      }

      const usersList = serverDbState.data?.users || [];
      const userMap = new Map<string, any>(usersList.map((u: any) => [u.id, u]));
      const allowedBranchSet = new Set(allowedBranches);

      const allScoped = (serverDbState.data?.auditLogs || [])
        .filter((log: any) => {
          if (scopedOrgId && log.organizationId !== scopedOrgId) return false;
          if (!canViewAll && log.branchId && !allowedBranchSet.has(log.branchId)) return false;
          if (branchId && log.branchId !== branchId) return false;
          if (userId && log.userId !== userId) return false;
          if (action && log.action !== action) return false;
          if (entity && log.entity !== entity) return false;
          if (dateFrom || dateTo) {
            const logDateIso = toAsuncionDateISO(log.createdAt);
            if (!logDateIso) return false;
            if (dateFrom && logDateIso < dateFrom) return false;
            if (dateTo && logDateIso > dateTo) return false;
          }
          if (search) {
            const term = search.toLowerCase();
            const u = log.userId ? userMap.get(log.userId) : null;
            const userMatch =
              u &&
              (`${u.firstName || ''} ${u.lastName || ''}`.toLowerCase().includes(term) ||
                String(u.documentNumber || '').includes(term) ||
                String(u.email || '').toLowerCase().includes(term));
            const ipMatch = String(log.ipAddress || '').toLowerCase().includes(term);
            const descMatch = String(log.description || '').toLowerCase().includes(term);
            const entityMatch = String(log.entity || '').toLowerCase().includes(term);
            const actionMatch = String(log.action || '').toLowerCase().includes(term);
            if (!userMatch && !ipMatch && !descMatch && !entityMatch && !actionMatch) return false;
          }
          return true;
        })
        .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      const total = allScoped.length;
      const logs = allScoped.slice(offset, offset + limit);
      const sensitiveAccessesCount = allScoped.filter(
        (l: any) => l.action === 'READ_SENSITIVE' || l.entity === 'CLINICAL_RECORD'
      ).length;
      const financialOperationsCount = allScoped.filter(
        (l: any) =>
          l.action === 'CASH_MOVEMENT' ||
          l.action === 'CLOSE_CASH_REGISTER' ||
          l.action === 'PAYMENT_ANNUL' ||
          l.entity === 'PAYMENT'
      ).length;
      const uniqueIpsCount = new Set(allScoped.map((l: any) => l.ipAddress).filter(Boolean)).size;

      return res.json({
        logs,
        total,
        limit,
        offset,
        hasMore: offset + logs.length < total,
        stats: {
          sensitiveAccessesCount,
          financialOperationsCount,
          uniqueIpsCount,
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
