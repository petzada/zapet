// Instâncias do painel, no modo teste (F2-24). Entra nas rotas por
// `shellRoutes({ pages: { instancias: <Instancias /> } })`. O CSS da tela é
// `./instancias/instancias.css`, importado no `main.tsx` depois do kit.
export {
  hasProblem,
  type InstanceSettings,
  type InstanceSettingsPatch,
  type InstanciasApi,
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
} from './http';
export { Instancias, type InstanciasProps, TOAST_MS } from './Instancias';
