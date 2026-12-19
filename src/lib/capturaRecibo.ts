import html2canvas from 'html2canvas';
import { toBlob } from 'html-to-image';

/**
 * Transforma o <SaleReceipt> já montado (id `receipt-<vendaId>`) em PNG.
 *
 * Usado pelo Crediário (botões de baixar/compartilhar) e pela Venda (recibo automático).
 * Motor primário: html-to-image, que serializa SÓ o nó do recibo — o html2canvas
 * clonava o documento inteiro (190 cards) e congelava a página. O html2canvas fica de reserva.
 */
export async function capturarRecibo(vendaId: string): Promise<Blob> {
    const el = document.getElementById(`receipt-${vendaId}`);
    if (!el) throw new Error('Elemento do recibo não foi montado a tempo.');

    // Garante que o logo terminou de carregar/decodificar (barato; cacheado).
    await Promise.all(
        Array.from(el.querySelectorAll('img')).map((img) =>
            img.complete ? Promise.resolve() : img.decode().catch(() => undefined)
        )
    );

    try {
        const rapido = await toBlob(el, {
            pixelRatio: 2,
            backgroundColor: '#ffffff',
            skipFonts: true, // recibo usa só fontes de sistema
            // Aplicado ao CLONE: neutraliza o position:absolute/left:-9999px
            // do nó vivo para o clone não sair do viewBox do SVG.
            style: { position: 'static', left: '0', top: '0', boxShadow: 'none' },
        });
        if (rapido) return rapido; // toBlob pode resolver null — trata como falha
        console.warn('html-to-image retornou null; usando html2canvas.');
    } catch (err) {
        console.warn('html-to-image falhou; usando html2canvas:', err);
    }

    const canvas = await html2canvas(el, {
        backgroundColor: '#ffffff',
        scale: 2,
        logging: false,
        useCORS: true,
        allowTaint: true,
        ignoreElements: (node) => {
            if (node.tagName === 'IMG') {
                const img = node as HTMLImageElement;
                if (!img.complete || img.naturalHeight === 0) return true;
            }
            return false;
        },
        onclone: (doc) => {
            // No clone, tira o recibo do position:absolute left:-9999px
            // para que html2canvas consiga medir os elementos corretamente.
            const clone = doc.getElementById(`receipt-${vendaId}`);
            if (clone) {
                clone.style.position = 'static';
                clone.style.left = '0';
                clone.style.top = '0';
            }
        },
    });
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob((b) => r(b), 'image/png'));
    if (!blob) throw new Error('Falha ao converter canvas em imagem.');
    return blob;
}

/** Espera o React montar o que acabou de entrar no estado (2 frames). */
export const esperarMontar = () =>
    new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
