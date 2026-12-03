import { useEffect, useState, type FormEvent } from 'react';
import { Check, LockKeyhole, Pencil, Plus, Search, Trash2, UnlockKeyhole, Users, X } from 'lucide-react';
import { api } from '../api';
import type { Account, LogAccessTarget, Monitor, UserRole } from '../types/monitor';
import type { UsersPageProps } from './types';
import { tw } from './tailwind';
import { useLanguage } from '../i18n';

export default function UsersPage({
  accounts,
  monitors,
  isAdmin,
  currentAccountId,
  onAccountCreate,
  onAccountUpdate,
  onAccountDelete,
  onMonitorAssignmentsChange,
}: UsersPageProps) {
  const { t, language } = useLanguage();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('user');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [assignmentUser, setAssignmentUser] = useState<Account | null>(null);
  const [assignedMonitorIds, setAssignedMonitorIds] = useState<string[]>([]);
  const [assignedLogAgentIds, setAssignedLogAgentIds] = useState<string[] | null>(null);
  const [assignmentTab, setAssignmentTab] = useState<'website' | 'logs'>('website');
  const [assignmentSearch, setAssignmentSearch] = useState('');
  const [localLogTargets, setLocalLogTargets] = useState<LogAccessTarget[]>([]);
  const [loadingLocalLogTargets, setLoadingLocalLogTargets] = useState(false);
  const [localLogTargetsError, setLocalLogTargetsError] = useState('');
  const [assignmentBusy, setAssignmentBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Account | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [editingUsername, setEditingUsername] = useState('');
  const [editingEmail, setEditingEmail] = useState('');
  const [editingPassword, setEditingPassword] = useState('');
  const [editBusy, setEditBusy] = useState(false);

  useEffect(() => {
    if (!assignmentUser) return;
    let active = true;
    setLocalLogTargets([]);
    setAssignedLogAgentIds(null);
    setLoadingLocalLogTargets(true);
    setLocalLogTargetsError('');
    api.logTargets()
      .then((targets) => {
        if (active) {
          setLocalLogTargets(targets);
          setAssignedLogAgentIds(targets
            .filter((target) => target.kind === 'agent' && target.ownerId === assignmentUser.id)
            .map((target) => target.id));
        }
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setLocalLogTargetsError(reason instanceof Error
          ? reason.message
          : 'Không thể tải máy local được phép.');
      })
      .finally(() => {
        if (active) setLoadingLocalLogTargets(false);
      });
    return () => { active = false; };
  }, [assignmentUser]);

  async function createAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await onAccountCreate(username.trim(), password, role, email.trim());
      setUsername('');
      setPassword('');
      setEmail('');
      setRole('user');
      setNotice(t('Đã tạo tài khoản.'));
    } catch (reason) {
      setError(reason instanceof Error ? t(reason.message) : t('Không thể tạo tài khoản.'));
    } finally {
      setBusy(false);
    }
  }

  async function updateAccount(id: string, changes: { role?: UserRole; isActive?: boolean; email?: string }) {
    setError('');
    setNotice('');
    try {
      await onAccountUpdate(id, changes);
      setNotice(t('Đã cập nhật tài khoản.'));
    } catch (reason) {
      setError(reason instanceof Error ? t(reason.message) : t('Không thể cập nhật tài khoản.'));
    }
  }

  async function saveAccountDetails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingAccount) return;
    setEditBusy(true);
    setError('');
    setNotice('');
    try {
      await onAccountUpdate(editingAccount.id, {
        username: editingUsername.trim(),
        email: editingEmail.trim(),
        ...(editingPassword ? { password: editingPassword } : {}),
      });
      setNotice(`${t('Đã cập nhật tài khoản')} ${editingUsername.trim()}.`);
      setEditingAccount(null);
      setEditingPassword('');
    } catch (reason) {
      setError(reason instanceof Error ? t(reason.message) : t('Không thể cập nhật tài khoản.'));
    } finally {
      setEditBusy(false);
    }
  }

  async function saveAssignments(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!assignmentUser) return;
    setAssignmentBusy(true);
    setError('');
    setNotice('');
    try {
      await onMonitorAssignmentsChange(
        assignmentUser.id,
        assignedMonitorIds,
        assignedLogAgentIds ?? undefined,
      );
      setNotice(`${t('Đã cập nhật quyền xem cho')} ${assignmentUser.username}.`);
      setAssignmentUser(null);
    } catch (reason) {
      setError(reason instanceof Error ? t(reason.message) : t('Không thể cập nhật quyền xem.'));
    } finally {
      setAssignmentBusy(false);
    }
  }

  function toggleMonitorAssignment(monitorId: string) {
    setAssignedMonitorIds((current) => current.includes(monitorId)
      ? current.filter((id) => id !== monitorId)
      : [...current, monitorId]);
  }

  function toggleLogAgentAssignment(agentId: string) {
    setAssignedLogAgentIds((current) => {
      const currentIds = current ?? [];
      return currentIds.includes(agentId)
        ? currentIds.filter((id) => id !== agentId)
        : [...currentIds, agentId];
    });
  }

  const searchTerm = assignmentSearch.trim().toLocaleLowerCase();
  const matchesAssignmentSearch = (...values: Array<string | undefined>) =>
    values.some((value) => value?.toLocaleLowerCase().includes(searchTerm));
  const allWebsiteMonitors = monitors.filter((monitor) => monitor.targetType !== 'LOCAL_HOST');
  const websiteMonitors = allWebsiteMonitors.filter((monitor) => matchesAssignmentSearch(
    monitor.name, monitor.url, monitor.ipAddress, monitor.hostname, monitor.agentId, monitor.targetType,
  ));
  const filteredLocalLogTargets = localLogTargets.filter((target) => matchesAssignmentSearch(
    target.name, target.ipAddress, target.hostname, target.agentId,
    target.kind === 'monitor' ? target.targetType : 'LOG_AGENT',
  ));
  const assignmentTargets = assignmentTab === 'website' ? websiteMonitors : filteredLocalLogTargets;
  const assignmentResultCount = assignmentTargets.length;

  async function deleteAccount() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setError('');
    setNotice('');
    try {
      await onAccountDelete(deleteTarget.id);
      setNotice(`${t('Đã xóa tài khoản')} ${deleteTarget.username}.`);
      setDeleteTarget(null);
    } catch (reason) {
      setError(reason instanceof Error ? t(reason.message) : t('Không thể xóa tài khoản.'));
    } finally {
      setDeleteBusy(false);
    }
  }

  if (!isAdmin) return null;

  return (
    <section className={tw('panel table-panel full-table-panel')}>
      <div className={tw('users-heading')}>
        <div><h2>{t('Quản lý tài khoản')}</h2><p>{t('Sửa tên đăng nhập, Gmail, mật khẩu; quản lý quyền và trạng thái. Admin nhận cảnh báo mọi website, User nhận cảnh báo website được gán.')}</p></div>
      </div>
      {error && <div className={tw('users-error')} role="alert">{error}</div>}
      {notice && <div className={tw('users-notice')} role="status">{notice}</div>}

      <form className={tw('user-create-form')} onSubmit={(event) => void createAccount(event)}>
        <label>{t('Tên tài khoản')}
          <input required minLength={3} maxLength={32} autoComplete="off" value={username} onChange={(event) => setUsername(event.target.value)} placeholder={t('Tên tài khoản mới')} />
        </label>
        <label>{t('Mật khẩu tạm thời')}
          <input required minLength={6} maxLength={128} type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder={t('Ít nhất 6 ký tự')} />
        </label>
        <label>{t('Gmail nhận cảnh báo (tùy chọn)')}
          <input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="user@example.com" />
        </label>
        <label>{t('Vai trò ban đầu')}
          <select value={role} onChange={(event) => setRole(event.target.value as UserRole)}>
            <option value="user">User</option>
            <option value="admin">Admin</option>
          </select>
        </label>
        <button className={tw('button button-primary user-create-submit')} type="submit" disabled={busy}><Plus size={13} /> {t('Tạo tài khoản')}</button>
      </form>

      <div className={tw('users-table-scroll')}>
        <table>
          <thead><tr><th>{t('TÀI KHOẢN')}</th><th>{t('GMAIL')}</th><th>{t('VAI TRÒ')}</th><th>{t('TRẠNG THÁI')}</th><th>{t('NGÀY TẠO')}</th><th>{t('HÀNH ĐỘNG')}</th></tr></thead>
          <tbody>
            {accounts.map((account) => (
              <tr key={account.id}>
                <td><strong>{account.username}</strong></td>
                <td>{account.email || t('Chưa cấu hình')}</td>
                <td>
                  <select
                    aria-label={`${t('Vai trò')} ${account.username}`}
                    value={account.role}
                    disabled={account.id === currentAccountId}
                    onChange={(event) => void updateAccount(account.id, { role: event.target.value as UserRole })}
                  >
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>
                </td>
                <td><span className={tw(account.isActive ? 'user-status user-status-active' : 'user-status user-status-locked')}>{t(account.isActive ? 'Đang hoạt động' : 'Đã khóa')}</span></td>
                <td>{new Date(account.createdAt).toLocaleDateString(language === 'vi' ? 'vi-VN' : 'en-US')}</td>
                <td>
                  <div className={tw('user-actions')}>
                    <button
                      className={tw('button button-secondary user-action-button')}
                      type="button"
                      onClick={() => {
                        setEditingAccount(account);
                        setEditingUsername(account.username);
                        setEditingEmail(account.email);
                        setEditingPassword('');
                      }}
                    >
                      <Pencil size={14} /> {t('Sửa tài khoản')}
                    </button>
                    {account.role === 'user' && (
                      <button
                        className={tw('button button-secondary user-action-button')}
                        type="button"
                        disabled={!account.isActive}
                        onClick={() => {
                          setAssignmentSearch('');
                          setAssignmentTab('website');
                          setLocalLogTargets([]);
                          setAssignedLogAgentIds(null);
                          setLoadingLocalLogTargets(true);
                          setLocalLogTargetsError('');
                          setAssignedMonitorIds(monitors
                            .filter((monitor) => monitor.ownerId === account.id)
                            .map((monitor) => monitor.id));
                          setAssignmentUser(account);
                        }}
                      >
                        <Users size={14} /> {t('Gán quyền xem')}
                      </button>
                    )}
                    <button
                      className={tw(account.isActive ? 'button user-action-button user-action-lock' : 'button user-action-button user-action-unlock')}
                      type="button"
                      disabled={account.id === currentAccountId}
                      onClick={() => void updateAccount(account.id, { isActive: !account.isActive })}
                    >
                      {account.isActive ? <LockKeyhole size={14} /> : <UnlockKeyhole size={14} />}
                      {t(account.isActive ? 'Khóa' : 'Mở khóa')}
                    </button>
                    <button
                      className={tw('button user-action-button user-action-delete')}
                      type="button"
                      disabled={account.id === currentAccountId}
                      onClick={() => setDeleteTarget(account)}
                    >
                      <Trash2 size={14} /> {t('Xóa')}
                    </button>
                    {account.id === currentAccountId && <span className={tw('current-account-label')}>{t('Bạn')}</span>}
                  </div>
                </td>
              </tr>
            ))}
            {accounts.length === 0 && <tr><td colSpan={6}><div className={tw('users-empty')}><Users size={20} />{t('Chưa có tài khoản.')}</div></td></tr>}
          </tbody>
        </table>
      </div>
      {editingAccount && (
        <div className={tw('assignment-backdrop')} onMouseDown={(event) => event.target === event.currentTarget && !editBusy && setEditingAccount(null)}>
          <section className={tw('assignment-dialog')} role="dialog" aria-modal="true" aria-labelledby="edit-user-title">
            <div className={tw('assignment-heading')}>
              <div><h2 id="edit-user-title">{t('Sửa tài khoản ·')} {editingAccount.username}</h2><p>{t(editingAccount.role === 'admin' ? 'Admin sẽ nhận cảnh báo của tất cả website.' : 'User sẽ nhận cảnh báo của các website được gán.')}</p></div>
              <button type="button" className={tw('assignment-close')} aria-label={t('Đóng')} disabled={editBusy} onClick={() => setEditingAccount(null)}><X size={18} /></button>
            </div>
            <form onSubmit={(event) => void saveAccountDetails(event)}>
              <label className={tw('user-email-edit-label')}>{t('Tên đăng nhập')}
                <input type="text" autoFocus autoComplete="username" required minLength={3} maxLength={32} pattern="[a-zA-Z0-9._-]{3,32}" value={editingUsername} onChange={(event) => setEditingUsername(event.target.value)} />
                <small>{t('3–32 ký tự: chữ, số, dấu chấm, gạch ngang hoặc gạch dưới.')}</small>
              </label>
              <label className={tw('user-email-edit-label')}>{t('Gmail nhận cảnh báo')}
                <input type="email" autoComplete="email" value={editingEmail} onChange={(event) => setEditingEmail(event.target.value)} placeholder="user@example.com" />
                <small>{t(editingAccount.role === 'admin' ? 'Admin nhận cảnh báo của mọi website.' : 'User nhận cảnh báo của các website được gán.')}</small>
              </label>
              <label className={tw('user-email-edit-label')}>{t('Mật khẩu mới (không bắt buộc)')}
                <input type="password" autoComplete="new-password" minLength={6} maxLength={128} value={editingPassword} onChange={(event) => setEditingPassword(event.target.value)} placeholder={t('Để trống để giữ nguyên mật khẩu')} />
                <small>{t('Nếu đặt mật khẩu mới, các phiên đăng nhập khác của tài khoản sẽ bị đăng xuất.')}</small>
              </label>
              <div className={tw('assignment-actions')}>
                <button type="button" className={tw('button button-secondary')} disabled={editBusy} onClick={() => setEditingAccount(null)}>{t('Hủy')}</button>
                <button type="submit" className={tw('button button-primary')} disabled={editBusy}>
                  <Check size={14} />{t(editBusy ? 'Đang lưu…' : 'Lưu thay đổi')}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {assignmentUser && (
        <div className={tw('assignment-backdrop')} onMouseDown={(event) => event.target === event.currentTarget && !assignmentBusy && setAssignmentUser(null)}>
          <section className={tw('assignment-dialog')} role="dialog" aria-modal="true" aria-labelledby="assignment-dialog-title">
            <div className={tw('assignment-heading')}>
              <div><h2 id="assignment-dialog-title">{t('Gán quyền xem cho')} {assignmentUser.username}</h2><p>{t('Chọn website để xem báo cáo, hoặc Agent/máy local để xem Log ERROR/CRITICAL nếu IP nằm trong allowlist.')}</p></div>
              <button type="button" className={tw('assignment-close')} aria-label={t('Đóng')} disabled={assignmentBusy} onClick={() => setAssignmentUser(null)}><X size={18} /></button>
            </div>
            <form onSubmit={(event) => void saveAssignments(event)}>
              <label className={tw('assignment-search')}>
                <Search size={15} aria-hidden="true" />
                <input
                  type="search"
                  autoFocus
                  aria-label={t('Tìm website hoặc máy local')}
                  placeholder={t('Tìm theo tên, URL, IP, hostname hoặc Agent ID')}
                  value={assignmentSearch}
                  onChange={(event) => setAssignmentSearch(event.target.value)}
                />
                <span aria-live="polite">{assignmentResultCount} {t('kết quả')}</span>
              </label>
              <div className={tw('assignment-tabs')} role="tablist" aria-label={t('Loại quyền xem')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={assignmentTab === 'website'}
                  aria-controls="assignment-targets-panel"
                  className={tw(`assignment-tab ${assignmentTab === 'website' ? 'assignment-tab-active' : ''}`)}
                  onClick={() => setAssignmentTab('website')}
                >
                  {t('Website')} <span>{allWebsiteMonitors.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={assignmentTab === 'logs'}
                  aria-controls="assignment-targets-panel"
                  className={tw(`assignment-tab ${assignmentTab === 'logs' ? 'assignment-tab-active' : ''}`)}
                  onClick={() => setAssignmentTab('logs')}
                >
                  {t('Log local')} <span>{localLogTargets.length}</span>
                </button>
              </div>
              <div className={tw('assignment-list')}>
                <div id="assignment-targets-panel" role="tabpanel" className={tw('assignment-tab-panel')}>
                  {assignmentTab === 'website' ? (
                    websiteMonitors.length > 0 ? websiteMonitors.map((monitor) => (
                      <AssignmentOption
                        key={monitor.id}
                        monitor={monitor}
                        assignmentUser={assignmentUser}
                        accounts={accounts}
                        checked={assignedMonitorIds.includes(monitor.id)}
                        onToggle={toggleMonitorAssignment}
                        t={t}
                      />
                    )) : allWebsiteMonitors.length === 0 ? (
                      <p className={tw('assignment-empty')}>{t('Chưa có website nào để gán.')}</p>
                    ) : (
                      <p className={tw('assignment-empty')}>{t('Không tìm thấy kết quả phù hợp.')}</p>
                    )
                  ) : loadingLocalLogTargets ? (
                    <p className={tw('assignment-empty')}>{t('Đang tải danh sách máy local...')}</p>
                  ) : localLogTargetsError ? (
                    <p className={tw('assignment-load-error')} role="alert">{t(localLogTargetsError)}</p>
                  ) : filteredLocalLogTargets.length > 0 ? (
                    filteredLocalLogTargets.map((target) => {
                      const checked = target.kind === 'agent'
                        ? (assignedLogAgentIds ?? []).includes(target.id)
                        : assignedMonitorIds.includes(target.id);
                      return (
                        <LogAssignmentOption
                          key={`${target.kind}:${target.id}`}
                          target={target}
                          assignmentUser={assignmentUser}
                          accounts={accounts}
                          checked={checked}
                          onToggle={() => target.kind === 'agent'
                            ? toggleLogAgentAssignment(target.id)
                            : toggleMonitorAssignment(target.id)}
                          t={t}
                        />
                      );
                    })
                  ) : localLogTargets.length === 0 ? (
                    <p className={tw('assignment-empty')}>{t('Chưa có Agent Log hoặc máy local để gán.')}</p>
                  ) : (
                    <p className={tw('assignment-empty')}>
                      {t('Không tìm thấy kết quả phù hợp.')}
                    </p>
                  )}
                </div>
              </div>
              <div className={tw('assignment-actions')}>
                <button type="button" className={tw('button button-secondary')} disabled={assignmentBusy} onClick={() => setAssignmentUser(null)}>{t('Hủy')}</button>
                <button type="submit" className={tw('button button-primary')} disabled={assignmentBusy}>
                  <Check size={14} />{t(assignmentBusy ? 'Đang lưu…' : 'Lưu phân quyền')}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {deleteTarget && (
        <div className={tw('assignment-backdrop')} onMouseDown={(event) => event.target === event.currentTarget && !deleteBusy && setDeleteTarget(null)}>
          <section className={tw('assignment-dialog delete-user-dialog')} role="alertdialog" aria-modal="true" aria-labelledby="delete-user-title" aria-describedby="delete-user-description">
            <div className={tw('assignment-heading')}>
              <div>
                <h2 id="delete-user-title">{t('Xóa tài khoản')} {deleteTarget.username}?</h2>
                <p id="delete-user-description">{t('Tài khoản và các phiên đăng nhập sẽ bị xóa. Website đang gán cho tài khoản này sẽ được giữ lại nhưng không còn User nào được cấp quyền xem.')}</p>
              </div>
              <button type="button" className={tw('assignment-close')} aria-label={t('Đóng')} disabled={deleteBusy} onClick={() => setDeleteTarget(null)}><X size={18} /></button>
            </div>
            <div className={tw('assignment-actions')}>
              <button type="button" className={tw('button button-secondary')} disabled={deleteBusy} onClick={() => setDeleteTarget(null)}>{t('Hủy')}</button>
              <button type="button" className={tw('button user-action-button user-action-delete')} disabled={deleteBusy} onClick={() => void deleteAccount()}>
                <Trash2 size={14} />{t(deleteBusy ? 'Đang xóa…' : 'Xóa tài khoản')}
              </button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}

function AssignmentOption({
  monitor,
  assignmentUser,
  accounts,
  checked,
  onToggle,
  t,
}: {
  monitor: Monitor;
  assignmentUser: Account;
  accounts: Account[];
  checked: boolean;
  onToggle: (monitorId: string) => void;
  t: (value: string) => string;
}) {
  const isLocalHost = monitor.targetType === 'LOCAL_HOST';
  const detail = isLocalHost
    ? monitor.ipAddress || monitor.hostname || monitor.agentId || t('Chưa có IP hoặc hostname')
    : monitor.url || monitor.hostname || monitor.ipAddress || t('Chưa có URL');
  const assignedToOther = monitor.ownerId && monitor.ownerId !== assignmentUser.id;
  const assignedUsername = assignedToOther
    ? accounts.find((account) => account.id === monitor.ownerId)?.username ?? t('User khác')
    : '';

  return (
    <label className={tw('assignment-option')}>
      <input type="checkbox" checked={checked} onChange={() => onToggle(monitor.id)} />
      <span>
        <strong>{monitor.name}</strong>
        <small>{detail}{assignedUsername ? ` · ${t('Hiện gán cho')} ${assignedUsername}` : ''}</small>
      </span>
    </label>
  );
}

function LogAssignmentOption({
  target,
  assignmentUser,
  accounts,
  checked,
  onToggle,
  t,
}: {
  target: LogAccessTarget;
  assignmentUser: Account;
  accounts: Account[];
  checked: boolean;
  onToggle: () => void;
  t: (value: string) => string;
}) {
  const assignedToOther = target.ownerId && target.ownerId !== assignmentUser.id;
  const assignedUsername = assignedToOther
    ? accounts.find((account) => account.id === target.ownerId)?.username ?? t('User khác')
    : '';
  const location = target.ipAddress || target.hostname || t('Chưa có IP LAN');
  const source = target.kind === 'agent' ? target.agentId : t('Máy giám sát');
  const details = [
    location,
    source,
    assignedUsername ? `${t('Hiện gán cho')} ${assignedUsername}` : '',
    !target.allowed ? t('IP chưa thuộc MONITOR_LOCAL_IP_ALLOWLIST; không thể cấp quyền mới.') : '',
  ].filter(Boolean).join(' · ');

  return (
    <label className={tw('assignment-option')}>
      <input
        type="checkbox"
        checked={checked}
        disabled={!target.allowed && !checked}
        onChange={onToggle}
      />
      <span>
        <strong>{target.name}</strong>
        <small>{details}</small>
      </span>
    </label>
  );
}
