const ORIGENS_DEV = ['http://localhost:5173', 'http://127.0.0.1:5173'];

/** Endereços do painel web que podem chamar a API pelo navegador. O app mobile não passa por CORS. */
export function origensPermitidas(env: NodeJS.ProcessEnv = process.env): string[] {
  const origens = (env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (origens.includes('*')) throw new Error('CORS_ORIGINS não aceita "*". Informe os endereços do painel web.');
  if (origens.length) return origens;
  if (env.NODE_ENV === 'production') {
    throw new Error('CORS_ORIGINS não configurado. Informe o endereço do painel web antes de iniciar em produção.');
  }
  return ORIGENS_DEV;
}
