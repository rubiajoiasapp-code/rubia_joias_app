import { describe, it, expect } from 'vitest';
import { estaDevendo } from './crediario';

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
