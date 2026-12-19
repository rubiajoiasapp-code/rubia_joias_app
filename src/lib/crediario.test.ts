import { describe, it, expect } from 'vitest';
import { estaDevendo, cobrarDesde } from './crediario';

describe('estaDevendo', () => {
    it('é falso sem saldo', () => {
        expect(estaDevendo(0)).toBe(false);
    });
    it('ignora diferença de arredondamento de até meio centavo', () => {
        expect(estaDevendo(0.004)).toBe(false);
        expect(estaDevendo(-0.004)).toBe(false);
    });
    it('é verdadeiro a partir de 1 centavo', () => {
        expect(estaDevendo(0.01)).toBe(true);
        expect(estaDevendo(58.5)).toBe(true);
    });
});

describe('cobrarDesde', () => {
    const p = (data_vencimento: string, saldo_devedor: number, pago = false) => ({ data_vencimento, saldo_devedor, pago });
    it('pega o vencimento mais antigo em aberto', () =>
        expect(cobrarDesde([p('2026-12-10', 50), p('2026-11-10', 50)], '2026-12-19')).toBe('2026-11-10'));
    it('conta a parcela que vence hoje', () =>
        expect(cobrarDesde([p('2026-12-19', 50)], '2026-12-19')).toBe('2026-12-19'));
    it('ignora a que vence amanhã', () =>
        expect(cobrarDesde([p('2026-12-20', 50)], '2026-12-19')).toBeNull());
    it('ignora paga e saldo de arredondamento', () =>
        expect(cobrarDesde([p('2026-11-10', 50, true), p('2026-11-11', 0.003)], '2026-12-19')).toBeNull());
});
