import { PERMISSION_TABLE, ROLES } from '@kgp/shared';
import { useMe } from '../lib/auth.tsx';
import { t } from '../lib/strings.ts';
import { PageHead } from './manage/common.tsx';
import { roleHint, roleName } from './manage/Users.tsx';

/** The permission table of each role (scope ROL-07). The same table is enforced by the server. */
export function Roles() {
  const me = useMe();
  return (
    <>
      <PageHead title={t('rolesTitle')} lede={t('rolesLede')} />
      <section className="panel" style={{ marginBottom: 16 }}>
        <dl className="role-list">
          {ROLES.map((r) => (
            <div key={r}><dt>{roleName(r)}{me.role === r && <> <span className="tag">{t('you')}</span></>}</dt><dd>{roleHint[r]}</dd></div>
          ))}
        </dl>
      </section>
      <section className="panel">
        <div className="perm-scroll">
        <table className="ltable perm-table">
          <caption className="sr-only">{t('rolesTitle')}</caption>
          <thead><tr><th scope="col">{t('rolesPermission')}</th>{ROLES.map((r) => <th key={r} scope="col" aria-current={me.role === r ? 'true' : undefined}>{roleName(r)}</th>)}</tr></thead>
          <tbody>
            {PERMISSION_TABLE.map((row) => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                {ROLES.map((r) => <td key={r} data-label={roleName(r)} className={row.cells[r] === 'No' ? 'muted' : ''}>{row.cells[r]}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </section>
    </>
  );
}
