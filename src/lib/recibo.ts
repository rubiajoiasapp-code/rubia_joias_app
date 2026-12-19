import { formatCurrency } from './format';
import { textoPixParaLegenda } from './pix';

/**
 * Legenda que vai junto da imagem do recibo para a cliente.
 * "Obrigada" no feminino: quem manda a mensagem é a dona da loja.
 * Com saldo em aberto, vai no fim o link da página /pix (a imagem não deixa copiar a chave).
 * Usada pelo botão do Crediário e pelo recibo automático da Venda: o texto é o mesmo nos dois.
 */
export function legendaRecibo(nome: string, valorTotal: number, saldoPendente: number, origem: string): string {
    return `Olá ${nome}! Segue o resumo da sua compra de ${formatCurrency(valorTotal)}. — Obrigada, Deus abençoe!`
        + (saldoPendente > 0.009 ? `\n\n${textoPixParaLegenda(origem)}` : '');
}

/**
 * Telefone digitado → só dígitos, sem o 55 do país, pronto para gravar no cadastro.
 * Devolve null quando não dá um celular/fixo brasileiro com DDD (10 ou 11 dígitos):
 * o recibo para número errado vai para um estranho, então número duvidoso não passa.
 */
export function telefoneParaRecibo(digitado: string): string | null {
    let d = (digitado || '').replace(/\D/g, '');
    if (d.length >= 12 && d.startsWith('55')) d = d.slice(2);
    if (d.startsWith('0')) d = d.replace(/^0+/, '');
    if (d.length !== 10 && d.length !== 11) return null;
    if (Number(d.slice(0, 2)) < 11) return null; // DDD começa em 11
    if (d.length === 11 && d[2] !== '9') return null; // celular de 11 dígitos começa com 9
    return d;
}
