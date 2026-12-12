// Instâncias do painel: modo teste (F2-24) e produção (F3-20). Entra nas rotas por
// `shellRoutes({ pages: { instancias: <Instancias /> } })`. O CSS da tela é
// `./instancias/instancias.css`, importado no `main.tsx` depois do kit.
export {
  type ConnectLink,
  type ConnectView,
  type DeletedInstance,
  hasProblem,
  type InstanceMode,
  type InstanceSettings,
  type InstanceSettingsPatch,
  type InstanciasApi,
  type PanelInstance,
  type PlanInfo,
  type PlanSummary,
  TEST_INSTANCE_LIMIT,
  type TestInstance,
} from './api';
export {
  createInstanciasApi,
  DASHBOARD_INSTANCES_PATH,
  type InstanceSettingsBody,
  type InstanciasApiOptions,
  InstanciasRequestError,
  toInstance,
  toSettings,
  toSummary,
} from './http';
export { Instancias, type InstanciasProps, TOAST_MS } from './Instancias';
