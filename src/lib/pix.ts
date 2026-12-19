/**
 * Chave PIX da loja: a cliente lê no recibo (PNG) e copia da legenda do WhatsApp.
 *
 * Um lugar só para a chave. O recibo mostra a forma com pontos (fácil de conferir
 * de olho) e a legenda leva só os dígitos: é o que a cliente cola no banco, e
 * todo app de banco aceita a chave CNPJ assim. O teste em pix.test.ts confere
 * que as duas formas são o mesmo número e que o CNPJ é válido (dígitos
 * verificadores), para um erro de digitação aqui nunca chegar à cliente.
 */
export const PIX_TITULAR = 'Maria Rubia Viana Lula';
export const PIX_TIPO = 'CNPJ';
export const PIX_CHAVE = '70122337000157';

/** 70122337000157 → 70.122.337/0001-57 */
export function formatarCnpj(digitos: string): string {
    const d = digitos.replace(/\D/g, '');
    return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
}

export const PIX_CHAVE_FORMATADA = formatarCnpj(PIX_CHAVE);

/** Confere os 2 dígitos verificadores do CNPJ (algoritmo da Receita). */
export function cnpjValido(valor: string): boolean {
    const d = valor.replace(/\D/g, '');
    if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
    const digito = (base: string) => {
        const pesos = base.length === 12
            ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
            : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
        const soma = base.split('').reduce((s, c, i) => s + Number(c) * pesos[i], 0);
        const resto = soma % 11;
        return resto < 2 ? 0 : 11 - resto;
    };
    const d1 = digito(d.slice(0, 12));
    const d2 = digito(d.slice(0, 12) + d1);
    return d.endsWith(`${d1}${d2}`);
}

/**
 * Bloco da legenda do WhatsApp. Mensagem comum de WhatsApp não aceita botão,
 * então o "botão" é o link para a página /pix (src/pages/Pix.tsx), onde um
 * toque copia a chave. A chave também vai SOZINHA na última linha, para quem
 * não quiser abrir o link.
 *
 * `origem` é o endereço do site (window.location.origin no app), para o link
 * apontar sempre para onde o app está publicado.
 */
export function textoPixParaLegenda(origem: string): string {
    return `Para pagar pelo PIX, toque no link e depois em "Copiar chave PIX":\n${origem.replace(/\/+$/, '')}/pix\n\n`
        + `Chave ${PIX_TIPO} (${PIX_TITULAR}):\n${PIX_CHAVE}`;
}
