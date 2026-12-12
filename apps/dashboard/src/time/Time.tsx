// "Time e marca" (F7-02, F7-02b, D-135, D-14): quem entra na conta e a cara do link de conexão.
// Sem quadro próprio na F8-00: segue a aba "Marca" do quadro 08 de cliente-final.html (nome que o
// cliente vê, logo, cor de destaque, endereço) e a lista/convite no padrão das outras telas.
//
// - Membros (Agentes 10 e Agência): convite por e-mail com papel, convites em aberto, troca de
//   papel (só o dono) e remoção. Membro só vê.
// - Marca (Agentes 3+): nome, cor com prévia (sem contraste, a página usa preto e branco), logo
//   (PNG, JPEG ou WebP até 256 KB) e o endereço da agência em `<slug>.zapet.dev`, com a
//   disponibilidade conferida enquanto digita e a prévia do link.
//
// O servidor confere papel e plano; a tela mostra o bloqueio (402) com o plano que libera.
import { BRAND_LOGO_MAX_BYTES, BRAND_LOGO_TYPES, TEAM_ROLE_LABELS } from '@zapet/contracts';
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { Dialog, Foot } from '../instancias/dialogs';
import { Icon } from '../shell/Icon';
import { paths } from '../shell/paths';
import { useShell } from '../shell/Shell';
import type {
  BrandBody,
  BrandLogoType,
  BrandSubdomainCheckBody,
  TeamBody,
  TeamInviteCreatedBody,
  TeamInviteRole,
  TeamMember,
  TimeApi,
} from './api';
import { TimeRequestError } from './http';

export interface TimeProps {
  readonly api: TimeApi;
}

type Tab = 'membros' | 'marca';

type Load<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly data: T }
  | { readonly kind: 'blocked'; readonly detail: string; readonly hint: string }
  | { readonly kind: 'error' };

function problemText(error: unknown): string {
  if (error instanceof TimeRequestError) {
    return [error.detail, error.hint].filter(Boolean).join(' ') || 'Não deu certo. Tente de novo.';
  }
  return 'Sem conexão com o Zapet. Confira a internet e tente de novo.';
}

function useLoad<T>(fetcher: () => Promise<T>) {
  const [state, setState] = useState<Load<T>>({ kind: 'loading' });
  const reload = useCallback(async () => {
    try {
      setState({ kind: 'ready', data: await fetcher() });
    } catch (error) {
      if (error instanceof TimeRequestError && error.status === 402) {
        setState({
          kind: 'blocked',
          detail: error.detail ?? 'Seu plano não inclui este recurso.',
          hint: error.hint ?? 'Veja os planos em Conta e faturas.',
        });
      } else setState({ kind: 'error' });
    }
  }, [fetcher]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return [state, setState, reload] as const;
}

export function Time({ api }: TimeProps) {
  const [tab, setTab] = useState<Tab>('membros');
  return (
    <div className="time">
      <div className="head">
        <div className="grow">
          <h2>Time e marca</h2>
          <p>Quem entra nesta conta e como o seu cliente vê o link de conexão.</p>
          <div className="ttabs" role="tablist" aria-label="Seções">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'membros'}
              className={tab === 'membros' ? 'ttab s' : 'ttab'}
              onClick={() => setTab('membros')}
            >
              Membros
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'marca'}
              className={tab === 'marca' ? 'ttab s' : 'ttab'}
              onClick={() => setTab('marca')}
            >
              Marca
            </button>
          </div>
        </div>
      </div>
      {tab === 'membros' ? <Members api={api} /> : <Brand api={api} />}
    </div>
  );
}

function Blocked({ detail, hint }: { readonly detail: string; readonly hint: string }) {
  return (
    <div className="card tcenter" role="status">
      <div className="empty flat">
        <h3>{detail}</h3>
        <p>{hint}</p>
        <div className="acts">
          <Link className="btn pri" to={paths.conta}>
            Ver planos
          </Link>
        </div>
      </div>
    </div>
  );
}

function Failed({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div className="card panel-err" role="alert">
      <p>Não conseguimos carregar agora.</p>
      <button type="button" className="btn sec sm" onClick={onRetry}>
        Tentar de novo
      </button>
    </div>
  );
}

// ---- Membros ----

function Members({ api }: { readonly api: TimeApi }) {
  const fetcher = useCallback(() => api.team(), [api]);
  const [state, setState, reload] = useLoad<TeamBody>(fetcher);
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<TeamInviteCreatedBody | null>(null);
  const [removing, setRemoving] = useState<TeamMember | null>(null);

  if (state.kind === 'loading') {
    return (
      <div className="card tlist" aria-busy="true" role="status" aria-label="Carregando o time" />
    );
  }
  if (state.kind === 'blocked') return <Blocked detail={state.detail} hint={state.hint} />;
  if (state.kind === 'error') return <Failed onRetry={() => void reload()} />;
  const team = state.data;
  const isOwner = team.role === 'owner';

  async function act(run: () => Promise<unknown>): Promise<void> {
    setProblem(null);
    try {
      await run();
      setState({ kind: 'ready', data: await api.team() });
    } catch (error) {
      setProblem(problemText(error));
    }
  }

  return (
    <div className="tpanel">
      {team.can_invite.length > 0 ? (
        <InviteForm
          roles={team.can_invite}
          onInvite={async (email, role) => {
            setProblem(null);
            const result = await api.invite(email, role);
            setCreated(result);
            setState({ kind: 'ready', data: await api.team() });
          }}
        />
      ) : (
        <div className="note-info" role="status">
          Você pode ver o time. Para convidar ou remover alguém, fale com quem é dono ou
          administrador da conta.
        </div>
      )}
      {created && <CreatedInvite invite={created} onClose={() => setCreated(null)} />}
      {problem && (
        <div className="note-warn" role="alert">
          {problem}
        </div>
      )}
      <section className="card tlist" aria-labelledby="time-membros">
        <div className="card-h">
          <h3 id="time-membros">Membros</h3>
          <small>{team.members.length}</small>
        </div>
        <ul className="trows">
          {team.members.map((member) => {
            const manageable =
              !member.you && member.role !== 'owner' && team.can_invite.includes(member.role);
            return (
              <li key={member.id} className="trow">
                <div className="twho">
                  <b>{member.name?.trim() || member.email}</b>
                  {member.name?.trim() && <span>{member.email}</span>}
                </div>
                {isOwner && member.role !== 'owner' ? (
                  <label className="trole">
                    <span className="vh">Papel de {member.name || member.email}</span>
                    <select
                      className="inp sel"
                      value={member.role}
                      onChange={(event) =>
                        void act(() =>
                          api.updateRole(member.id, event.target.value as TeamInviteRole),
                        )
                      }
                    >
                      <option value="admin">{TEAM_ROLE_LABELS.admin}</option>
                      <option value="member">{TEAM_ROLE_LABELS.member}</option>
                    </select>
                  </label>
                ) : (
                  <span className="chip">
                    {TEAM_ROLE_LABELS[member.role]}
                    {member.you && ' · você'}
                  </span>
                )}
                {manageable ? (
                  <button type="button" className="btn gho sm" onClick={() => setRemoving(member)}>
                    <Icon name="trash" />
                    Remover
                  </button>
                ) : (
                  <span className="tgap" />
                )}
              </li>
            );
          })}
        </ul>
      </section>
      {team.invites.length > 0 && (
        <section className="card tlist" aria-labelledby="time-convites">
          <div className="card-h">
            <h3 id="time-convites">Convites em aberto</h3>
            <small>{team.invites.length}</small>
          </div>
          <ul className="trows">
            {team.invites.map((invite) => (
              <li key={invite.id} className="trow">
                <div className="twho">
                  <b>{invite.email}</b>
                  <span>
                    {TEAM_ROLE_LABELS[invite.role]} ·{' '}
                    {invite.status === 'pending'
                      ? `vale até ${shortDate(invite.expires_at)}`
                      : 'venceu'}
                  </span>
                </div>
                <span className={invite.status === 'pending' ? 'status s-wait' : 'status s-off'}>
                  <span className="dot" />
                  {invite.status === 'pending' ? 'Aguardando' : 'Vencido'}
                </span>
                {team.can_invite.includes(invite.role) ? (
                  <button
                    type="button"
                    className="btn gho sm"
                    onClick={() => void act(() => api.revokeInvite(invite.id))}
                  >
                    Cancelar
                  </button>
                ) : (
                  <span className="tgap" />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {removing && (
        <RemoveMemberDialog
          member={removing}
          onRemove={() => api.remove(removing.id)}
          onDone={async () => {
            setRemoving(null);
            setState({ kind: 'ready', data: await api.team() });
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}

/** "Remover do time": modal do sistema de design, com o que acontece na hora. */
function RemoveMemberDialog({
  member,
  onRemove,
  onDone,
  onClose,
}: {
  readonly member: TeamMember;
  readonly onRemove: () => Promise<unknown>;
  readonly onDone: () => Promise<void>;
  readonly onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const who = member.name?.trim() || member.email;

  async function confirm(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await onRemove();
    } catch (error) {
      setProblem(problemText(error));
      setBusy(false);
      return;
    }
    await onDone().catch(() => undefined);
  }

  return (
    <Dialog
      title={`Remover ${who} do time?`}
      busy={busy}
      onClose={onClose}
      onSubmit={() => void confirm()}
    >
      <ul>
        <li>A pessoa sai na hora de todas as sessões do painel.</li>
        <li>
          Ferramentas de IA que ela autorizou e as keys do terminal (CLI) dela param de valer.
        </li>
        <li>As API keys criadas no painel continuam: são da integração da conta.</li>
        <li>Para voltar, ela precisa de um convite novo.</li>
      </ul>
      {problem && (
        <p className="limit" role="alert">
          {problem}
        </p>
      )}
      <Foot busy={busy} onClose={onClose} confirm="Remover do time" danger />
    </Dialog>
  );
}

function InviteForm({
  roles,
  onInvite,
}: {
  readonly roles: readonly TeamInviteRole[];
  readonly onInvite: (email: string, role: TeamInviteRole) => Promise<void>;
}) {
  const emailId = useId();
  const roleId = useId();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<TeamInviteRole>(
    roles.includes('member') ? 'member' : (roles[0] ?? 'member'),
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!email.trim()) {
      setProblem('Digite o e-mail da pessoa.');
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await onInvite(email.trim(), role);
      setEmail('');
    } catch (error) {
      setProblem(problemText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card tinvite" onSubmit={(event) => void submit(event)} noValidate>
      <div className="card-h">
        <h3>Convidar para o time</h3>
        <small>O link vale 48 horas e uma vez só</small>
      </div>
      <div className="tfields">
        <div className="field grow">
          <label htmlFor={emailId}>E-mail</label>
          <input
            id={emailId}
            className={problem ? 'inp e' : 'inp'}
            type="email"
            autoComplete="off"
            placeholder="nome@empresa.com.br"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={roleId}>Papel</label>
          <select
            id={roleId}
            className="inp sel"
            value={role}
            onChange={(event) => setRole(event.target.value as TeamInviteRole)}
          >
            {roles.map((r) => (
              <option key={r} value={r}>
                {TEAM_ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="btn pri" disabled={busy}>
          <Icon name="send" />
          {busy ? 'Enviando…' : 'Convidar'}
        </button>
      </div>
      <p className="tnote">
        <b>Administrador</b> opera a conta e convida membros. <b>Membro</b> só vê.
      </p>
      {problem && (
        <span className="hint err" role="alert">
          {problem}
        </span>
      )}
    </form>
  );
}

function CreatedInvite({
  invite,
  onClose,
}: {
  readonly invite: TeamInviteCreatedBody;
  readonly onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={invite.email_sent ? 'note-info tcreated' : 'note-warn tcreated'} role="status">
      <p>
        {invite.email_sent
          ? `Convite enviado para ${invite.email}. Se preferir, mande o link você mesmo:`
          : `Não conseguimos mandar o e-mail para ${invite.email}. Mande este link para a pessoa:`}
      </p>
      <div className="tlink">
        <code>{invite.url}</code>
        <button
          type="button"
          className="btn sec sm"
          onClick={() => {
            void navigator.clipboard
              .writeText(invite.url)
              .then(() => setCopied(true))
              .catch(() => setCopied(false));
          }}
        >
          <Icon name={copied ? 'check' : 'copy'} />
          {copied ? 'Copiado' : 'Copiar'}
        </button>
        <button type="button" className="btn gho sm" onClick={onClose}>
          Fechar
        </button>
      </div>
    </div>
  );
}

function shortDate(iso: string): string {
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'America/Sao_Paulo',
  }).format(new Date(iso));
}

// ---- Marca ----

const HEX = /^#[0-9a-fA-F]{6}$/;

function Brand({ api }: { readonly api: TimeApi }) {
  const { me } = useShell();
  const canEdit = me.account?.role !== 'member';
  const fetcher = useCallback(() => api.brand(), [api]);
  const [state, setState, reload] = useLoad<BrandBody>(fetcher);

  if (state.kind === 'loading') {
    return (
      <div className="card tlist" aria-busy="true" role="status" aria-label="Carregando a marca" />
    );
  }
  if (state.kind === 'blocked') return <Blocked detail={state.detail} hint={state.hint} />;
  if (state.kind === 'error') return <Failed onRetry={() => void reload()} />;
  return (
    <BrandForm
      api={api}
      brand={state.data}
      canEdit={canEdit}
      onSaved={(data) => setState({ kind: 'ready', data })}
    />
  );
}

function BrandForm({
  api,
  brand,
  canEdit,
  onSaved,
}: {
  readonly api: TimeApi;
  readonly brand: BrandBody;
  readonly canEdit: boolean;
  readonly onSaved: (brand: BrandBody) => void;
}) {
  const nameId = useId();
  const colorId = useId();
  const logoId = useId();
  const [name, setName] = useState(brand.display_name ?? '');
  const [color, setColor] = useState(brand.accent_color ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const colorOk = color === '' || HEX.test(color);
  const logoUrl = api.logoUrl(brand);

  async function run(task: () => Promise<BrandBody>): Promise<void> {
    setBusy(true);
    setProblem(null);
    setSaved(false);
    try {
      onSaved(await task());
      setSaved(true);
    } catch (error) {
      setProblem(problemText(error));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent): void {
    event.preventDefault();
    if (!colorOk) {
      setProblem('A cor precisa ser um hex de 6 dígitos, como #0e7c66.');
      return;
    }
    void run(() =>
      api.updateBrand({ display_name: name.trim() || null, accent_color: color || null }),
    );
  }

  function pickLogo(file: File | undefined): void {
    if (!file) return;
    if (!(BRAND_LOGO_TYPES as readonly string[]).includes(file.type)) {
      setProblem('O logo precisa ser PNG, JPEG ou WebP. SVG não é aceito.');
      return;
    }
    if (file.size > BRAND_LOGO_MAX_BYTES) {
      setProblem('O logo passa de 256 KB. Diminua a imagem e tente de novo.');
      return;
    }
    void run(() => api.uploadLogo(file, file.type as BrandLogoType));
  }

  const previewColor = HEX.test(color) ? color : null;
  const usable = previewColor === brand.accent_color ? brand.accent_usable : true;

  return (
    <div className="tpanel tbrand">
      {!canEdit && (
        <div className="note-info" role="status">
          Você pode ver a marca. Para mudar, fale com quem é dono ou administrador da conta.
        </div>
      )}
      <form className="card" onSubmit={save} noValidate>
        <div className="card-h">
          <h3>Como o cliente vê o link</h3>
          <small>Vale para todo link de conexão novo e para os que já foram enviados</small>
        </div>
        <div className="tbrandgrid">
          <fieldset className="tfieldset" disabled={!canEdit || busy}>
            <div className="field">
              <label htmlFor={nameId}>Nome que o cliente vê</label>
              <input
                id={nameId}
                className="inp"
                maxLength={60}
                placeholder="Agência Pixel"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <span className="hint">Aparece no topo da página, no lugar do Zapet.</span>
            </div>
            <div className="field">
              <label htmlFor={colorId}>Cor de destaque</label>
              <div className="tcolor">
                <input
                  type="color"
                  aria-label="Escolher a cor"
                  value={previewColor ?? '#121212'}
                  onChange={(event) => setColor(event.target.value)}
                />
                <input
                  id={colorId}
                  className={colorOk ? 'inp mono' : 'inp mono e'}
                  placeholder="#0e7c66"
                  maxLength={7}
                  value={color}
                  onChange={(event) => setColor(event.target.value.trim())}
                />
              </div>
              <span className={usable ? 'hint' : 'hint err'}>
                {usable
                  ? 'Vai nos botões da página. Se não tiver contraste, usamos preto e branco.'
                  : 'Esta cor não tem contraste com texto: a página usa preto e branco.'}
              </span>
            </div>
            <div className="field">
              <label htmlFor={logoId}>Logo</label>
              <div className="tlogo">
                {logoUrl ? (
                  <img src={logoUrl} alt="Logo atual" />
                ) : (
                  <span className="tlogo-empty">
                    <Icon name="image" />
                  </span>
                )}
                <label className="btn sec sm" htmlFor={logoId}>
                  <Icon name="upload" />
                  {brand.logo ? 'Trocar' : 'Enviar'}
                </label>
                <input
                  id={logoId}
                  className="vh"
                  type="file"
                  accept={BRAND_LOGO_TYPES.join(',')}
                  onChange={(event) => {
                    pickLogo(event.target.files?.[0]);
                    event.target.value = '';
                  }}
                />
                {brand.logo && (
                  <button
                    type="button"
                    className="btn gho sm"
                    onClick={() => void run(() => api.removeLogo())}
                  >
                    Tirar
                  </button>
                )}
              </div>
              <span className="hint">PNG, JPEG ou WebP, até 256 KB. Quadrado fica melhor.</span>
            </div>
            <div className="tacts">
              <button type="submit" className="btn pri">
                {busy ? 'Salvando…' : 'Salvar'}
              </button>
              {saved && (
                <span className="tsaved" role="status">
                  <Icon name="check" />
                  Salvo
                </span>
              )}
            </div>
          </fieldset>
          <Preview
            name={name.trim()}
            color={usable ? previewColor : null}
            on={previewColor === brand.accent_color ? brand.accent_on : null}
            logoUrl={logoUrl}
          />
        </div>
        {problem && (
          <span className="hint err" role="alert">
            {problem}
          </span>
        )}
      </form>
      <Subdomain api={api} brand={brand} canEdit={canEdit} onSaved={onSaved} />
    </div>
  );
}

const SLUG_HINT = '3 a 30 letras minúsculas, números ou hífens, sem hífen no começo ou no fim.';

function slugText(check: BrandSubdomainCheckBody): { cls: string; text: string } {
  if (check.current) return { cls: 'hint ok', text: 'É o endereço atual da sua conta.' };
  if (check.available) return { cls: 'hint ok', text: 'Disponível.' };
  if (check.reason === 'reserved')
    return { cls: 'hint err', text: 'Este nome é reservado do Zapet.' };
  if (check.reason === 'taken') return { cls: 'hint err', text: 'Já é de outra conta do Zapet.' };
  return { cls: 'hint err', text: `Use ${SLUG_HINT}` };
}

/**
 * Endereço da agência (F7-02b): `<slug>.zapet.dev` abre a página de conexão com a marca dela. A
 * disponibilidade é conferida enquanto a pessoa digita (sem gravar nada); salvar troca a base dos
 * links novos. O endereço antigo fica preso à conta por 30 dias (os links já enviados seguem).
 */
function Subdomain({
  api,
  brand,
  canEdit,
  onSaved,
}: {
  readonly api: TimeApi;
  readonly brand: BrandBody;
  readonly canEdit: boolean;
  readonly onSaved: (brand: BrandBody) => void;
}) {
  const slugId = useId();
  const current = brand.subdomain;
  const [slug, setSlug] = useState(current?.slug ?? '');
  const [check, setCheck] = useState<BrandSubdomainCheckBody | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const typed = slug.trim().toLowerCase();

  useEffect(() => {
    setCheck(null);
    if (!typed || typed === current?.slug) return;
    let live = true;
    const timer = setTimeout(() => {
      api.checkSubdomain(typed).then(
        (result) => {
          if (live) setCheck(result);
        },
        () => {
          if (live) setCheck(null);
        },
      );
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, typed, current?.slug]);

  async function run(task: () => Promise<BrandBody>): Promise<void> {
    setBusy(true);
    setProblem(null);
    try {
      const saved = await task();
      onSaved(saved);
      setSlug(saved.subdomain?.slug ?? '');
    } catch (error) {
      setProblem(problemText(error));
    } finally {
      setBusy(false);
    }
  }

  const status = check && check.slug === typed ? slugText(check) : null;
  const preview = typed ? `https://${typed}.zapet.dev` : null;
  const canSave = canEdit && !busy && typed !== '' && typed !== current?.slug && !!check?.available;

  return (
    <section className="card" aria-labelledby={`${slugId}-h`}>
      <div className="card-h">
        <h3 id={`${slugId}-h`}>Endereço da página</h3>
        {current && (
          <span className="status s-ok">
            <span className="dot" />
            No ar
          </span>
        )}
      </div>
      <form
        className="tdomain"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave) void run(() => api.setSubdomain(typed));
        }}
      >
        <div className="field grow">
          <label htmlFor={slugId}>Endereço da sua agência</label>
          <div className="tslug">
            <span className="tslug-fix">https://</span>
            <input
              id={slugId}
              className="inp mono"
              placeholder="agencia-pixel"
              maxLength={30}
              autoComplete="off"
              spellCheck={false}
              value={slug}
              disabled={!canEdit || busy}
              aria-describedby={`${slugId}-s`}
              onChange={(event) => setSlug(event.target.value)}
            />
            <span className="tslug-fix">.zapet.dev</span>
          </div>
          <span id={`${slugId}-s`} className={status?.cls ?? 'hint'} role="status">
            {status?.text ?? SLUG_HINT}
          </span>
        </div>
        {preview && (
          <p className="tnote">
            Os links de conexão novos vão sair como <code>{preview}/…</code>, com o seu nome, logo e
            cor.
          </p>
        )}
        <div className="tacts">
          <button type="submit" className="btn sec" disabled={!canSave}>
            {current ? 'Trocar endereço' : 'Usar este endereço'}
          </button>
          {current && (
            <button
              type="button"
              className="btn gho"
              disabled={!canEdit || busy}
              onClick={() => void run(() => api.removeSubdomain())}
            >
              Tirar
            </button>
          )}
        </div>
        {problem && (
          <span className="hint err" role="alert">
            {problem}
          </span>
        )}
        <p className="tnote">
          {current
            ? 'Trocou ou tirou? O endereço antigo fica guardado para a sua conta por 30 dias e os links já enviados nele continuam abrindo.'
            : 'Sem endereço próprio, o link sai em conectar.zapet.dev, já com o seu nome, logo e cor.'}
        </p>
      </form>
    </section>
  );
}

/** Prévia do topo da página de conexão, com os valores que vão para lá. */
function Preview({
  name,
  color,
  on,
  logoUrl,
}: {
  readonly name: string;
  readonly color: string | null;
  readonly on: string | null;
  readonly logoUrl: string | null;
}) {
  // A cor da conta não é token: entra só como variável, e só depois de validada como hex.
  const style = color
    ? ({ '--brand-accent': color, '--brand-on': on ?? 'var(--color-on-primary)' } as Record<
        string,
        string
      >)
    : undefined;
  return (
    <figure className="tpreview" aria-label="Prévia da página de conexão" style={style}>
      <div className="tpreview-top">
        {logoUrl && <img src={logoUrl} alt="" />}
        <b>{name || 'zapet'}</b>
      </div>
      <div className="tpreview-body">
        <span>Conecte o WhatsApp da sua empresa</span>
        <span className={color ? 'tpreview-btn branded' : 'tpreview-btn'}>Mostrar o QR code</span>
      </div>
    </figure>
  );
}
