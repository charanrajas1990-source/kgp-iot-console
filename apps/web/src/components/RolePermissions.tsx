import { Link } from 'react-router';
import { PERMISSION_TABLE, ROLES, type PermissionRow, type Role } from '@kgp/shared';
import { t } from '../lib/strings.ts';
import { roleName } from '../pages/manage/Users.tsx';

/** A tick with its limit in words ("Own devices"), or a dash. Drawn in the brand colour: green is only for device state. */
function Cell({ row, role }: { row: PermissionRow; role: Role }) {
  const word = row.cells[role];
  if (word === 'No') return <><span aria-hidden="true" className="muted">—</span><span className="sr-only">{word}</span></>;
  const plain = word === 'Yes' || word === 'All';
  return (
    <>
      <svg className="perm-tick" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><rect width="20" height="20" rx="5" /><path d="m5.5 10.5 3 3 6-7" /></svg>
      <span className={plain ? 'sr-only' : 'perm-limit'}>{word === 'Yes (approval)' ? t('permApproval') : word}</span>
    </>
  );
}

/** The main permissions of each role at a glance, on the Users page as in the client's prototype. */
export function RolePermissions() {
  return (
    <section className="panel" style={{ marginBottom: 16 }} aria-labelledby="role-perm">
      <div className="panel-head"><h2 id="role-perm">{t('permTitle')}</h2><Link to="/roles">{t('permAll')}</Link></div>
      <div className="perm-scroll">
        <table className="perm-short" aria-labelledby="role-perm">
          <thead><tr><th scope="col">{t('permCapability')}</th>{ROLES.map((r) => <th key={r} scope="col" title={roleName(r)}>{r}</th>)}</tr></thead>
          <tbody>
            {PERMISSION_TABLE.filter((row) => row.main).map((row) => (
              <tr key={row.label}><th scope="row">{row.label}</th>{ROLES.map((r) => <td key={r}><Cell row={row} role={r} /></td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
