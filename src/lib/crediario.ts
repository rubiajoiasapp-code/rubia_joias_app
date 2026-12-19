// Meio centavo: algumas vendas antigas diferem por 1 a 3 centavos de arredondamento
// e não devem contar como dívida.
const TOLERANCIA = 0.005;

/** Venda com saldo a receber. `totalPendente` é a soma de `saldo_devedor` das parcelas. */
export function estaDevendo(totalPendente: number): boolean {
    return totalPendente > TOLERANCIA;
}

type ParcelaCobranca = { pago: boolean; saldo_devedor: number | null; data_vencimento: string };

/**
 * Vencimento mais antigo ainda em aberto até hoje (inclusive), ou null se não há o que cobrar.
 * Compara as datas como texto ISO: `new Date('2026-12-19')` seria 21:00 do dia anterior em Brasília.
 */
export function cobrarDesde(parcelas: ParcelaCobranca[], hojeISO: string): string | null {
    const abertas = parcelas
        .filter(p => !p.pago && Number(p.saldo_devedor ?? 0) > TOLERANCIA && p.data_vencimento <= hojeISO)
        .map(p => p.data_vencimento)
        .sort();
    return abertas[0] ?? null;
}
