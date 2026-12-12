import { HttpClient, type RequestOptions, type ZapetOptions } from './core.js';
import type { HealthResponse } from './generated/openapi.js';
import {
  Agents,
  Chats,
  Communities,
  Contacts,
  Groups,
  Instances,
  Media,
  Messages,
} from './resources.js';
import { Webhooks } from './webhooks.js';

/**
 * Cliente da API do Zapet.
 *
 * ```ts
 * import { Zapet } from 'zapet';
 * const zapet = new Zapet(); // lê ZAPET_API_KEY
 * await zapet.messages.send(process.env.ZAPET_INSTANCE_ID!, { to: '11999999999', text: 'Oi!' });
 * ```
 */
export class Zapet {
  readonly instances: Instances;
  readonly messages: Messages;
  readonly chats: Chats;
  readonly contacts: Contacts;
  readonly media: Media;
  readonly groups: Groups;
  readonly communities: Communities;
  readonly agents: Agents;
  readonly webhooks: Webhooks;
  private readonly http: HttpClient;

  constructor(options: ZapetOptions = {}) {
    this.http = new HttpClient(options);
    this.instances = new Instances(this.http);
    this.messages = new Messages(this.http);
    this.chats = new Chats(this.http);
    this.contacts = new Contacts(this.http);
    this.media = new Media(this.http);
    this.groups = new Groups(this.http);
    this.communities = new Communities(this.http);
    this.agents = new Agents(this.http);
    this.webhooks = new Webhooks(options.webhookSecret);
  }

  /** `GET /v1/health`: responde `{ status: 'ok' }` com a API no ar. */
  health(options?: RequestOptions): Promise<HealthResponse> {
    return this.http.call('getHealth', { options });
  }

  /** URL base em uso (padrão `https://api.zapet.dev`). */
  get baseUrl(): string {
    return this.http.baseUrl;
  }
}
