// Meio centavo: algumas vendas antigas diferem por 1 a 3 centavos de arredondamento
// e não devem contar como dívida.
const TOLERANCIA = 0.005;

/** Venda com saldo a receber. `totalPendente` é a soma de `saldo_devedor` das parcelas. */
export function estaDevendo(totalPendente: number): boolean {
    return totalPendente > TOLERANCIA;
}
