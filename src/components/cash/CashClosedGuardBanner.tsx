import React, { useState } from 'react';
import { Lock, Unlock } from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { isSuperAdminRole, validateBackendAuthorization } from '../../security/rbacHierarchy.ts';
import { OpenCashRegisterModal } from './OpenCashRegisterModal.tsx';

export function canSessionOpenCashRegister(session: any): boolean {
  if (!session) return false;
  if (isSuperAdminRole(session.role)) return true;

  const roles = dbStore.getRoles();
  const roleObj = roles.find((r) => r.id === session.role);
  const rolePerms: string[] = Array.isArray((roleObj as any)?.permissions)
    ? (roleObj as any).permissions
    : [];
  const customPerms: string[] = Array.isArray(session.customPermissions)
    ? session.customPermissions
    : [];
  const revokedPerms = new Set<string>(
    Array.isArray(session.revokedPermissions) ? session.revokedPermissions : []
  );

  const hasDynamic = (perm: string) => {
    if (revokedPerms.has(perm)) return false;
    if (customPerms.includes(perm) || customPerms.includes('*')) return true;
    if (rolePerms.includes(perm) || rolePerms.includes('*')) return true;
    return validateBackendAuthorization({
      actor: {
        userId: session.userId,
        role: session.role,
        organizationId: session.organizationId,
        allowedBranchIds: session.allowedBranchIds || [],
      },
      resource: 'CASH',
      action: 'CREATE',
      permission: perm,
    }).authorized;
  };

  return hasDynamic('cash.open_close') || hasDynamic('cash.manage_own_branch');
}

interface CashClosedGuardBannerProps {
  branchId: string;
  message?: string | null;
  onCashOpened?: () => void;
  className?: string;
}

export const CashClosedGuardBanner: React.FC<CashClosedGuardBannerProps> = ({
  branchId,
  message,
  onCashOpened,
  className = '',
}) => {
  const { session } = useAuth();
  const [isOpenCashModalOpen, setIsOpenCashModalOpen] = useState(false);

  const branch = dbStore.getBranches().find((b) => b.id === branchId);
  const canOpen = canSessionOpenCashRegister(session);

  return (
    <>
      <div
        className={`p-3 bg-amber-50 border border-amber-300 rounded-xl text-xs text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${className}`}
        role="alert"
      >
        <div className="flex items-start gap-2 min-w-0">
          <Lock className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <p className="font-semibold text-amber-950">
              Caja cerrada{branch?.name ? ` en ${branch.name}` : ''}
            </p>
            <p className="text-[11px] text-amber-900 mt-0.5 leading-snug">
              {message ||
                'Debe abrir un turno de caja en esta sucursal antes de registrar cobros o movimientos de dinero. Los datos ingresados se conservan.'}
            </p>
          </div>
        </div>

        {canOpen && branchId && (
          <button
            type="button"
            onClick={() => setIsOpenCashModalOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 min-h-[38px] bg-[#0F5C63] hover:bg-[#0B464B] text-white text-xs font-semibold rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            <Unlock className="h-3.5 w-3.5" />
            <span>Abrir caja</span>
          </button>
        )}
      </div>

      <OpenCashRegisterModal
        isOpen={isOpenCashModalOpen}
        onClose={() => setIsOpenCashModalOpen(false)}
        branchId={branchId}
        zIndexClass="z-[70]"
        onOpened={() => {
          setIsOpenCashModalOpen(false);
          if (onCashOpened) onCashOpened();
        }}
      />
    </>
  );
};
