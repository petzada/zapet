// Aba Configurações da instância (instancias.html, quadros 06 e 07 e folha S3): identificação,
// conversas (Inbox) com o prazo do histórico da conta (D-140) e, por último, desconectar e excluir.
// O envio pelo MCP não tem interruptor: a D-141 liberou o MCP sem limite.
import { RETENTION_ADDONS } from '@zapet/pricing';
import { type ReactNode, useEffect, useId, useState } from 'react';
import type { InstanceSettings, InstanciasApi, TestInstance } from './api';
import { CopyButton } from './CopyButton';
import { InboxDialog } from './dialogs';
import { RetencaoDialog } from './Retencao';

type SettingKey = 'storeConversations';

export interface ConfiguracoesProps {
  readonly api: InstanciasApi;
  readonly instance: TestInstance;
  readonly onRename: () => void;
  readonly onRemove: () => void;
  /** Produção: "Desconectar o número" (a vaga e as conversas ficam). */
  readonly onDisconnect?: () => void;
}

export function Configuracoes(props: ConfiguracoesProps) {
  const { api, instance, onRename, onRemove, onDisconnect } = props;
  const live = instance.mode === 'live';
  const [settings, setSettings] = useState<InstanceSettings | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState<SettingKey | null>(null);
  /** O que não salvou, para o "Tentar de novo" repetir o mesmo pedido. */
  const [unsaved, setUnsaved] = useState<{ key: SettingKey; value: boolean } | null>(null);
  /** Ligar ou desligar a Inbox pede confirmação antes. */
  const [inboxAsk, setInboxAsk] = useState<boolean | null>(null);
  /** "Guardar por mais tempo" (D-140): produção, com a Inbox ligada. */
  const [retentionAsk, setRetentionAsk] = useState(false);

  // `attempt` entra para o "Tentar de novo" refazer a carga.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` só dispara a nova tentativa.
  useEffect(() => {
    let current = true;
    setSettings(null);
    setLoadFailed(false);
    setSaving(null);
    setUnsaved(null);
    setInboxAsk(null);
    api.settings(instance.id).then(
      (loaded) => {
        if (current) setSettings(loaded);
      },
      () => {
        if (current) setLoadFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [api, instance.id, attempt]);

  async function save(key: SettingKey, value: boolean): Promise<void> {
    if (saving) return;
    const id = instance.id;
    setSaving(key);
    setUnsaved(null);
    try {
      const saved = await api.saveSettings(id, { [key]: value });
      setSettings(saved);
    } catch {
      // Volta ao estado anterior e diz na linha (S3, "Não salvou").
      setUnsaved({ key, value });
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="cfg">
      <div className="g">
        <h4>Identificação</h4>
        <div className="r">
          <div>
            <b>Nome</b>
            <span className="d">{instance.name}</span>
          </div>
          <button type="button" className="btn sec sm" onClick={onRename}>
            Renomear
          </button>
        </div>
        <div className="r">
          <div>
            <b>ID para o código</b>
            <span className="d">Nunca muda. A instância também não troca de projeto.</span>
          </div>
          <span className="idc">
            <code>{instance.id}</code>
            <CopyButton text={instance.id} compact />
          </span>
        </div>
      </div>
      {loadFailed ? (
        <div className="g" role="alert">
          <div className="r">
            <div>
              <b>Não conseguimos carregar as configurações</b>
              <span className="d">Nada mudou: elas continuam como estavam.</span>
            </div>
            <button
              type="button"
              className="btn sec sm"
              onClick={() => setAttempt((count) => count + 1)}
            >
              Tentar de novo
            </button>
          </div>
        </div>
      ) : !settings ? (
        <section className="g" aria-busy="true" aria-label="Carregando as configurações">
          <div className="sk w30" />
          <div className="sk tall" />
          <div className="sk tall" />
        </section>
      ) : (
        <div className="g">
          <h4>Conversas (Inbox)</h4>
          <Toggle
            title="Guardar conversas"
            on={settings.storeConversations}
            saving={saving === 'storeConversations'}
            locked={saving !== null}
            failed={unsaved?.key === 'storeConversations'}
            onToggle={() => setInboxAsk(!settings.storeConversations)}
            onRetry={() => unsaved && void save(unsaved.key, unsaved.value)}
          >
            {settings.storeConversations ? (
              `Texto e mídia por ${settings.retentionDays} dias, para ler na Inbox e pela API. O prazo é o mesmo para todos os números da conta.`
            ) : (
              <>
                <b>Só relay:</b> o webhook entrega tudo e nada fica guardado, nem para o suporte.
              </>
            )}
          </Toggle>
          {live && settings.storeConversations && (
            <div className="r">
              <div>
                <b>Histórico da conta</b>
                <span className="d">{`${settings.retentionDays} dias. Também dá para guardar ${RETENTION_ADDONS.map((a) => a.days).join(' ou ')} dias.`}</span>
              </div>
              <button type="button" className="btn sec sm" onClick={() => setRetentionAsk(true)}>
                Guardar por mais tempo
              </button>
            </div>
          )}
        </div>
      )}
      <div className="g danger">
        <h4>{live ? 'Desconectar e excluir' : 'Excluir'}</h4>
        {live && onDisconnect && instance.status !== 'created' && (
          <div className="r">
            <div>
              <b>Desconectar o número</b>
              <span className="d">A vaga, as conversas e as configurações ficam.</span>
            </div>
            <button type="button" className="btn sec sm" onClick={onDisconnect}>
              Desconectar
            </button>
          </div>
        )}
        <div className="r">
          <div>
            <b>Excluir instância</b>
            <span className="d">
              {live
                ? 'Libera a vaga. Dá para restaurar por 7 dias.'
                : 'Instância de teste: some na hora, sem os 7 dias.'}
            </span>
          </div>
          <button type="button" className="btn sec sm del" onClick={onRemove}>
            Excluir
          </button>
        </div>
      </div>
      {retentionAsk && settings && (
        <RetencaoDialog current={settings.retentionDays} onClose={() => setRetentionAsk(false)} />
      )}
      {inboxAsk !== null && (
        <InboxDialog
          store={inboxAsk}
          retentionDays={settings?.retentionDays ?? 0}
          onClose={() => setInboxAsk(null)}
          onConfirm={() => {
            const value = inboxAsk;
            setInboxAsk(null);
            void save('storeConversations', value);
          }}
        />
      )}
    </div>
  );
}

interface ToggleProps {
  readonly title: string;
  readonly on: boolean;
  /** Este switch está salvando: mostra "Salvando…" e trava (S3). */
  readonly saving: boolean;
  /** Outro switch está salvando: este espera. */
  readonly locked: boolean;
  /** A última troca não salvou: a linha diz e oferece de novo (S3). */
  readonly failed: boolean;
  readonly onToggle: () => void;
  readonly onRetry: () => void;
  readonly children: ReactNode;
}

function Toggle({ title, on, saving, locked, failed, onToggle, onRetry, children }: ToggleProps) {
  const titleId = useId();
  const state = on ? 'ligado' : 'desligado';
  return (
    <div className="r">
      <div>
        <b id={titleId}>{title}</b>
        {failed ? (
          <span className="d err" role="alert">
            {`Não conseguimos salvar. Continua ${state}. `}
            <button type="button" className="retry" onClick={onRetry}>
              Tentar de novo
            </button>
          </span>
        ) : (
          <span className="d">{children}</span>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={titleId}
        aria-busy={saving || undefined}
        disabled={locked}
        className={`sw${on ? ' on' : ''}${saving ? ' busy' : ''}`}
        onClick={onToggle}
      >
        {saving ? 'Salvando…' : on ? 'Ligado' : 'Desligado'}
        <i />
      </button>
    </div>
  );
}
