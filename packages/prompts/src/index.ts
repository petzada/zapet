// Prompts por ferramenta de IA (F5-06, D-52) e receitas de agente por público (D-132).
export {
  AGENT_RECIPES,
  type AgentRecipe,
  AUDIENCES,
  type Audience,
  fillRecipeText,
  INTEGRATION_TOOLS,
  type RecipeField,
  type RecipeMinimumPlan,
  recipeCreateRequest,
  recipeExampleValues,
  recipeMcpPrompt,
} from './recipes.js';
export { INSTANCE_PLACEHOLDER, KEY_RULE, SECRET_NAMES, type SecretName } from './shared.js';
export {
  buildToolPrompt,
  buildToolPrompts,
  PROMPT_TOOL_LABELS,
  PROMPT_TOOLS,
  type PromptArchitecture,
  type PromptTool,
  type ToolPrompt,
  type ToolPromptOptions,
} from './tools.js';
export { DEFAULT_DOMAIN, type PromptUrls, promptUrls } from './urls.js';
