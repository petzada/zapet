// Import `?raw` do Vite/Vitest (usado só nos testes, para ler a OpenAPI como texto).
declare module '*?raw' {
  const content: string;
  export default content;
}
