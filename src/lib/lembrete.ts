/**
 * Texto do lembrete diário que o robô do WhatsApp manda para a Rubia
 * (scripts/whatsapp-rubia.mjs). Função pura: sem banco, sem relógio, sem import,
 * para o robô (Node, que lê TypeScript direto) e o Vitest usarem o mesmo código.
 *
 * Datas chegam como texto ISO ("2026-12-19") e são comparadas como texto. Nunca
 * `new Date('2026-12-19')`: em Brasília isso vira 21:00 do dia anterior (ver CLAUDE.md).
 */

export interface ParcelaAberta {
    cliente: string;
    numero: number;
    /** Quanto falta pagar desta parcela. */
    saldo: number;
    /** Data de vencimento, ISO: "AAAA-MM-DD". */
    vencimento: string;
}

const real = (n: number) =>
    n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/\u00a0/g, ' ');

const diaMes = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/** Centavo de sobra (arredondamento) não é dívida. */
const emAberto = (p: ParcelaAberta) => p.saldo > 0.009;

/**
 * Monta a mensagem. Devolve null quando não há nada a dizer: nada vence hoje e
 * ninguém está em atraso. Nesse dia o robô não envia nada.
 */
export function montarLembrete(parcelas: ParcelaAberta[], hojeISO: string, linkApp: string): string | null {
    const abertas = parcelas.filter(emAberto);
    const hoje = abertas
        .filter((p) => p.vencimento === hojeISO)
        .sort((a, b) => a.cliente.localeCompare(b.cliente, 'pt-BR'));
    const atrasadas = abertas.filter((p) => p.vencimento < hojeISO);

    if (hoje.length === 0 && atrasadas.length === 0) return null;

    const soma = (l: ParcelaAberta[]) => l.reduce((t, p) => t + p.saldo, 0);
    const linhas = [`💎 *Rubia Joias · lembrete de ${diaMes(hojeISO)}*`, ''];

    if (hoje.length > 0) {
        linhas.push(`*Vence hoje: ${hoje.length} ${hoje.length === 1 ? 'parcela' : 'parcelas'} · ${real(soma(hoje))}*`);
        for (const p of hoje) linhas.push(`• ${p.cliente} · parcela ${p.numero} · ${real(p.saldo)}`);
    } else {
        linhas.push('Nenhuma parcela vence hoje.');
    }

    if (atrasadas.length > 0) {
        const clientes = new Set(atrasadas.map((p) => p.cliente)).size;
        linhas.push('', `*Em atraso: ${clientes} ${clientes === 1 ? 'cliente' : 'clientes'} · ${real(soma(atrasadas))}*`);
    }

    linhas.push('', `Ver no app: ${linkApp.replace(/\/+$/, '')}/crediario`);
    return linhas.join('\n');
}
