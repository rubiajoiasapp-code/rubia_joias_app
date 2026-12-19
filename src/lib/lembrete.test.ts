import { describe, expect, it } from 'vitest';
import { montarLembrete, type ParcelaAberta } from './lembrete';

const LINK = 'https://loja.exemplo/';
const p = (cliente: string, vencimento: string, saldo = 100, numero = 1): ParcelaAberta => ({
    cliente,
    numero,
    saldo,
    vencimento,
});

describe('montarLembrete', () => {
    it('não envia nada quando nada vence hoje e ninguém está em atraso', () => {
        expect(montarLembrete([p('Ana', '2026-12-20')], '2026-12-19', LINK)).toBeNull();
        expect(montarLembrete([], '2026-12-19', LINK)).toBeNull();
    });

    it('lista quem vence hoje, em ordem alfabética, com o total', () => {
        const t = montarLembrete(
            [p('Bia', '2026-12-19', 150, 2), p('Ana', '2026-12-19', 50.5, 1)],
            '2026-12-19',
            LINK,
        )!;
        expect(t).toContain('lembrete de 19/12');
        expect(t).toContain('*Vence hoje: 2 parcelas · R$ 200,50*');
        expect(t.indexOf('Ana')).toBeLessThan(t.indexOf('Bia'));
        expect(t).toContain('• Bia · parcela 2 · R$ 150,00');
        expect(t).not.toContain('Em atraso');
        expect(t.endsWith('Ver no app: https://loja.exemplo/crediario')).toBe(true);
    });

    it('parcela que vence hoje não conta como atraso (bug de fuso já visto no app)', () => {
        const t = montarLembrete([p('Ana', '2026-12-19')], '2026-12-19', LINK)!;
        expect(t).not.toContain('Em atraso');
    });

    it('conta clientes em atraso uma vez só, mesmo com várias parcelas', () => {
        const t = montarLembrete(
            [p('Ana', '2026-12-01', 100), p('Ana', '2026-11-01', 100), p('Bia', '2026-12-18', 30)],
            '2026-12-19',
            LINK,
        )!;
        expect(t).toContain('Nenhuma parcela vence hoje.');
        expect(t).toContain('*Em atraso: 2 clientes · R$ 230,00*');
    });

    it('ignora saldo zerado ou de centavo de arredondamento', () => {
        expect(montarLembrete([p('Ana', '2026-12-19', 0.004), p('Bia', '2026-12-01', 0)], '2026-12-19', LINK)).toBeNull();
    });

    it('usa o singular com 1', () => {
        const t = montarLembrete([p('Ana', '2026-12-19'), p('Bia', '2026-12-10')], '2026-12-19', LINK)!;
        expect(t).toContain('*Vence hoje: 1 parcela ·');
        expect(t).toContain('*Em atraso: 1 cliente ·');
    });
});
