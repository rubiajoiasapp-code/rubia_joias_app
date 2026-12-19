import { describe, expect, it } from 'vitest';
import { PIX_CHAVE, PIX_CHAVE_FORMATADA, cnpjValido, formatarCnpj, textoPixParaLegenda } from './pix';

describe('chave PIX da loja', () => {
    it('é um CNPJ válido (um dígito trocado aqui iria parar no banco da cliente)', () => {
        expect(cnpjValido(PIX_CHAVE)).toBe(true);
    });

    it('a forma do recibo e a da legenda são o mesmo número', () => {
        expect(PIX_CHAVE_FORMATADA).toBe('70.122.337/0001-57');
        expect(PIX_CHAVE_FORMATADA.replace(/\D/g, '')).toBe(PIX_CHAVE);
    });

    it('a legenda termina com a chave sozinha na linha, só dígitos', () => {
        const linhas = textoPixParaLegenda('https://loja.exemplo').split('\n');
        expect(linhas[linhas.length - 1]).toBe(PIX_CHAVE);
    });

    it('a legenda leva o link da página /pix, sem barra dobrada', () => {
        expect(textoPixParaLegenda('https://loja.exemplo/')).toContain('\nhttps://loja.exemplo/pix\n');
    });
});

describe('cnpjValido', () => {
    it('recusa dígito verificador errado, tamanho errado e dígitos repetidos', () => {
        expect(cnpjValido('70122337000158')).toBe(false);
        expect(cnpjValido('7012233700015')).toBe(false);
        expect(cnpjValido('11111111111111')).toBe(false);
    });

    it('aceita com ou sem pontuação', () => {
        expect(cnpjValido('70.122.337/0001-57')).toBe(true);
        expect(formatarCnpj('70.122.337/0001-57')).toBe('70.122.337/0001-57');
    });
});
