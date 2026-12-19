import { describe, expect, it } from 'vitest';
import { legendaRecibo, telefoneParaRecibo } from './recibo';

describe('telefoneParaRecibo', () => {
    it('aceita celular com máscara', () => expect(telefoneParaRecibo('(73) 99962-6212')).toBe('73999626212'));
    it('tira o 55 do país', () => expect(telefoneParaRecibo('+55 73 99962-6212')).toBe('73999626212'));
    it('tira o 0 da operadora', () => expect(telefoneParaRecibo('073 99962-6212')).toBe('73999626212'));
    it('aceita fixo/celular antigo de 10 dígitos', () => expect(telefoneParaRecibo('73 3211-1234')).toBe('7332111234'));
    it('recusa sem DDD', () => expect(telefoneParaRecibo('99962-6212')).toBeNull());
    it('recusa vazio', () => expect(telefoneParaRecibo('')).toBeNull());
    it('recusa 11 dígitos que não é celular', () => expect(telefoneParaRecibo('73 39962-6212')).toBeNull());
    it('recusa DDD inválido', () => expect(telefoneParaRecibo('10 99962-6212')).toBeNull());
});

describe('legendaRecibo', () => {
    it('à vista: sem link do PIX', () => {
        const t = legendaRecibo('Ana', 150, 0, 'https://x.app');
        expect(t).toMatch(/R\$\s150,00/);
        expect(t).not.toContain('/pix');
    });
    it('com saldo: termina com o link do PIX', () => {
        expect(legendaRecibo('Ana', 150, 100, 'https://x.app')).toContain('https://x.app/pix');
    });
});
