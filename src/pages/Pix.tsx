import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { PIX_CHAVE, PIX_CHAVE_FORMATADA, PIX_TIPO, PIX_TITULAR } from '../lib/pix';

/**
 * /pix — página PÚBLICA aberta pelo link da mensagem do recibo no WhatsApp.
 * O WhatsApp não deixa pôr botão numa mensagem comum; o link traz a cliente
 * até aqui, onde um toque copia só a chave (em dígitos, que todo banco aceita).
 */

// Cópia em três degraus: a API moderna; o execCommand para navegador antigo ou
// navegador interno de app; e, se os dois falharem, a chave fica selecionada
// na tela para a cliente copiar com o dedo — nunca um beco sem saída.
async function copiarTexto(texto: string): Promise<boolean> {
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(texto);
            return true;
        }
    } catch {
        // cai para o degrau seguinte
    }
    try {
        const area = document.createElement('textarea');
        area.value = texto;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        area.setSelectionRange(0, texto.length);
        const ok = document.execCommand('copy');
        document.body.removeChild(area);
        return ok;
    } catch {
        return false;
    }
}

const Pix = () => {
    const [estado, setEstado] = useState<'inicio' | 'copiada' | 'falhou'>('inicio');

    const copiar = async () => {
        const ok = await copiarTexto(PIX_CHAVE);
        setEstado(ok ? 'copiada' : 'falhou');
        if (ok && navigator.vibrate) navigator.vibrate(40);
    };

    return (
        <div className="min-h-screen bg-gradient-to-b from-pink-50 to-white flex items-center justify-center p-5">
            <div className="w-full max-w-sm bg-white rounded-2xl shadow-lg overflow-hidden">
                <div className="bg-gradient-to-br from-pink-500 to-pink-700 p-6 text-center text-white">
                    <img
                        src="/logo-simbolo.png"
                        alt="Rubia Joias"
                        className="h-16 w-16 mx-auto rounded-lg bg-black p-1 object-contain"
                    />
                    <h1 className="mt-3 text-2xl font-bold">Rubia Joias</h1>
                    <p className="text-sm opacity-90">Pagamento pelo PIX</p>
                </div>

                <div className="p-6 text-center">
                    <p className="text-xs font-bold tracking-wider text-pink-700 uppercase">Chave {PIX_TIPO}</p>
                    {/* select-all: no último degrau, um toque seleciona a chave inteira */}
                    <p className="mt-1 text-2xl font-bold text-gray-900 select-all break-all">{PIX_CHAVE_FORMATADA}</p>
                    <p className="mt-1 text-sm font-semibold text-gray-700">{PIX_TITULAR}</p>

                    <button
                        type="button"
                        onClick={copiar}
                        className={`mt-6 w-full flex items-center justify-center gap-2 rounded-xl py-4 text-lg font-bold text-white shadow-md transition active:scale-95 ${
                            estado === 'copiada' ? 'bg-green-600' : 'bg-pink-600 hover:bg-pink-700'
                        }`}
                    >
                        {estado === 'copiada' ? <Check className="h-6 w-6" /> : <Copy className="h-6 w-6" />}
                        {estado === 'copiada' ? 'Chave copiada!' : 'Copiar chave PIX'}
                    </button>

                    {estado === 'copiada' && (
                        <p className="mt-4 text-sm text-gray-700">
                            Agora abra o app do seu banco, entre em <strong>PIX</strong> e cole a chave.
                            Confira se aparece o nome <strong>{PIX_TITULAR}</strong>.
                        </p>
                    )}
                    {estado === 'falhou' && (
                        <p className="mt-4 text-sm text-red-700">
                            Não consegui copiar sozinho. Toque e segure a chave acima e escolha <strong>Copiar</strong>.
                        </p>
                    )}
                </div>
            </div>
        </div>
    );
};

export default Pix;
