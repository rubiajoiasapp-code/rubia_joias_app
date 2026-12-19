import { estaDevendo } from '../lib/crediario';
import React, { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { mensagemDeErro } from '../lib/erro';
import { Calendar, DollarSign, User, Check, X, Edit2, ChevronDown, ChevronUp, AlertCircle, Trash2, Download, MessageCircle, RefreshCw, Loader2, Search, Banknote } from 'lucide-react';
import html2canvas from 'html2canvas';
import { toBlob } from 'html-to-image';
import SaleReceipt from '../components/SaleReceipt';
import {
    todayLocalISO, splitInstallments, roundMoney, normalizePhone, formatCurrency,
    anexarObservacao, registroAbatimento, registroQuitacao, registroEstorno,
} from '../lib/format';
import { cacheGet, cacheSet, cacheInvalidate } from '../lib/cache';
import { notify } from '../lib/notify';
import { lerTudo } from '../lib/lerTudo';
import { textoPixParaLegenda } from '../lib/pix';

interface Sale {
    id: string;
    cliente_id: string;
    data_venda: string;
    valor_total: number;
    forma_pagamento: string;
    cliente: {
        nome: string;
    };
}

interface Installment {
    id: string;
    venda_id: string;
    numero_parcela: number;
    valor_parcela: number;
    data_vencimento: string;
    data_pagamento: string | null;
    pago: boolean;
    // Quanto já entrou desta parcela. Permite pagamento parcial: a cliente paga
    // R$ 45,68 de uma de R$ 100,00 e o restante fica pendurado.
    valor_pago: number;
    // Coluna gerada no banco (valor_parcela - valor_pago). Nunca calcule o saldo aqui:
    // o banco é a fonte da verdade, e é isso que impede as telas de divergirem.
    saldo_devedor: number;
    observacoes: string | null;
}

interface SaleItem {
    id: string;
    quantidade: number;
    valor_unitario: number;
    subtotal?: number;
    produto: {
        descricao: string;
        categoria: string | null;
        codigo: string | null;
    } | null;
}

interface SaleWithInstallments extends Sale {
    parcelas: Installment[];
    itens: SaleItem[];
    totalPago: number;
    totalPendente: number;
}

/**
 * Linha crua de `itens_venda` como o PostgREST devolve.
 *
 * `produto` chega ora como objeto, ora como array de um elemento, dependendo de como o
 * PostgREST resolve o relacionamento — por isso o tipo aceita os dois e o código
 * normaliza logo na leitura.
 */
interface LinhaItemVenda {
    id: string;
    venda_id: string;
    quantidade: number | string;
    valor_unitario: number | string;
    subtotal: number | string | null;
    produto: SaleItem['produto'] | SaleItem['produto'][];
}

interface AplicacaoPagamento {
    parcela: Installment;
    aplicar: number;
    novoSaldo: number;
}

// Distribui um pagamento pela fila de parcelas em aberto, da mais antiga para a mais
// nova. A cliente chega com R$ 154,00 para duas parcelas de R$ 100,00: a dona lança o
// valor inteiro, a 1ª quita e os R$ 54,00 descem para a 2ª, que fica com R$ 46,00.
//
// A cascata é sempre PARA FRENTE. Se ela abriu a 2ª parcela, a sobra vai para a 3ª e
// nunca volta para a 1ª: o que ficou para trás é decisão dela, não da conta.
const distribuirPagamento = (valor: number, fila: Installment[]) => {
    let restante = roundMoney(valor);
    const plano: AplicacaoPagamento[] = [];

    for (const parcela of fila) {
        if (restante <= 0) break;
        const saldo = roundMoney(Number(parcela.saldo_devedor));
        if (saldo <= 0) continue;
        const aplicar = roundMoney(Math.min(restante, saldo));
        plano.push({ parcela, aplicar, novoSaldo: roundMoney(saldo - aplicar) });
        restante = roundMoney(restante - aplicar);
    }

    // `sobra > 0` significa dinheiro que não coube em parcela nenhuma — a dona digitou
    // mais do que a cliente deve daqui para frente.
    return { plano, sobra: restante };
};

// Remove acentos para busca tolerante ("debora" acha "Débora").
const stripAccents = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

// Baixa um Blob como PNG via âncora — ao contrário de window.open, não exige
// gesto recente do usuário, então nunca cai no bloqueador de pop-up.
const triggerPngDownload = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = fileName;
    link.href = url;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const Credit: React.FC = () => {
    // Lê cache sincronicamente na primeira renderização. Se existir, a página
    // aparece instantânea; o revalidate roda em background.
    const initialCached = cacheGet<SaleWithInstallments[]>('credit_sales');
    const [sales, setSales] = useState<SaleWithInstallments[]>(initialCached || []);
    const [loading, setLoading] = useState(!initialCached);
    const [expandedSale, setExpandedSale] = useState<string | null>(null);
    const [editingInstallment, setEditingInstallment] = useState<Installment | null>(null);
    const [filter, setFilter] = useState<'DEVENDO' | 'TODAS' | 'PARCELADAS' | 'AVISTA'>('DEVENDO');
    const [searchTerm, setSearchTerm] = useState('');
    const [renegotiating, setRenegotiating] = useState<SaleWithInstallments | null>(null);
    const [renegotiationForm, setRenegotiationForm] = useState({
        downPayment: 0,
        newInstallments: 3
    });
    const [editForm, setEditForm] = useState({
        valor_parcela: '',
        data_vencimento: '',
        pago: false
    });
    // Abatimento parcial: a cliente paga parte da parcela no balcão.
    const [abatendo, setAbatendo] = useState<Installment | null>(null);
    const [abatimentoValor, setAbatimentoValor] = useState('');
    const [salvandoAbatimento, setSalvandoAbatimento] = useState(false);
    // Recibo renderizado sob demanda — evita 156 recibos no DOM.
    const [capturingSale, setCapturingSale] = useState<SaleWithInstallments | null>(null);
    // Feedback dos botões de compartilhar/baixar + trava de reentrância.
    const [sharingSaleId, setSharingSaleId] = useState<string | null>(null);
    const [sharingAction, setSharingAction] = useState<'share' | 'download' | null>(null);
    const busyRef = useRef(false); // guarda síncrona — estado React atualiza tarde demais p/ duplo clique

    const mountedRef = useRef(true);

    useEffect(() => {
        mountedRef.current = true;
        fetchSalesWithInstallments();
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const closeRenegotiation = () => {
        setRenegotiating(null);
        setRenegotiationForm({ downPayment: 0, newInstallments: 3 });
    };

    const closeEditing = () => {
        setEditingInstallment(null);
        setEditForm({ valor_parcela: '', data_vencimento: '', pago: false });
    };

    const fetchSalesWithInstallments = async () => {
        try {
            // 3 leituras totais em paralelo (em vez de N+1 por venda). `lerTudo` pagina e
            // falha se não trouxer tudo: o servidor corta em 1.000 linhas sem avisar.
            const [salesData, parcelasData, itensData] = await Promise.all([
                lerTudo<Sale>((de, ate) =>
                    supabase
                        .from('vendas')
                        .select(`*, cliente:clientes(nome)`, { count: 'exact' })
                        .order('data_venda', { ascending: false })
                        .order('id')
                        .range(de, ate),
                ),
                lerTudo<Installment>((de, ate) =>
                    supabase
                        .from('parcelas_venda')
                        .select('*', { count: 'exact' })
                        .order('numero_parcela')
                        .order('id')
                        .range(de, ate),
                ),
                lerTudo<LinhaItemVenda>((de, ate) =>
                    supabase
                        .from('itens_venda')
                        .select(`
                            id,
                            venda_id,
                            quantidade,
                            valor_unitario,
                            subtotal,
                            produto:produtos(descricao, categoria, codigo)
                        `, { count: 'exact' })
                        .order('id')
                        .range(de, ate),
                ),
            ]);

            if (salesData.length === 0) {
                if (mountedRef.current) setSales([]);
                return;
            }

            // Indexa parcelas e itens por venda_id
            const parcelasByVenda = new Map<string, Installment[]>();
            parcelasData.forEach((p: Installment) => {
                const arr = parcelasByVenda.get(p.venda_id) || [];
                arr.push(p);
                parcelasByVenda.set(p.venda_id, arr);
            });

            const itensByVenda = new Map<string, SaleItem[]>();
            itensData.forEach((raw: LinhaItemVenda) => {
                const arr = itensByVenda.get(raw.venda_id) || [];
                arr.push({
                    id: raw.id,
                    quantidade: Number(raw.quantidade),
                    valor_unitario: Number(raw.valor_unitario),
                    subtotal: raw.subtotal != null ? Number(raw.subtotal) : undefined,
                    produto: Array.isArray(raw.produto) ? raw.produto[0] || null : raw.produto
                });
                itensByVenda.set(raw.venda_id, arr);
            });

            const salesWithInstallments: SaleWithInstallments[] = salesData.map((sale: Sale) => {
                const parcelas = (parcelasByVenda.get(sale.id) || []).sort(
                    (a, b) => a.numero_parcela - b.numero_parcela
                );
                // Soma por valor_pago/saldo_devedor, não por valor_parcela filtrado por
                // `pago`: uma parcela parcialmente paga precisa entrar nos DOIS totais,
                // cada um pela sua fatia.
                const totalPago = parcelas.reduce((sum, p) => sum + Number(p.valor_pago ?? 0), 0);
                const totalPendente = parcelas.reduce((sum, p) => sum + Number(p.saldo_devedor ?? 0), 0);
                return {
                    ...sale,
                    parcelas,
                    itens: itensByVenda.get(sale.id) || [],
                    totalPago,
                    totalPendente
                };
            });

            if (!mountedRef.current) return;
            setSales(salesWithInstallments);
            cacheSet('credit_sales', salesWithInstallments);
        } catch (error) {
            console.error('Erro ao buscar vendas parceladas:', error);
            if (mountedRef.current && sales.length === 0) {
                notify.error('Erro ao carregar vendas parceladas');
            }
        } finally {
            if (mountedRef.current) setLoading(false);
        }
    };

    const handleEditInstallment = (installment: Installment) => {
        setEditingInstallment(installment);
        setEditForm({
            valor_parcela: installment.valor_parcela.toString(),
            data_vencimento: installment.data_vencimento,
            pago: installment.pago
        });
    };

    const handleSaveInstallment = async () => {
        if (!editingInstallment) return;

        const valor = parseFloat(editForm.valor_parcela);
        if (!Number.isFinite(valor) || valor < 0) {
            notify.warning('Valor da parcela inválido.');
            return;
        }
        if (!editForm.data_vencimento) {
            notify.warning('Data de vencimento inválida.');
            return;
        }

        try {
            const { error } = await supabase
                .from('parcelas_venda')
                .update({
                    valor_parcela: roundMoney(valor),
                    data_vencimento: editForm.data_vencimento,
                    pago: editForm.pago,
                    data_pagamento: editForm.pago ? todayLocalISO() : null
                })
                .eq('id', editingInstallment.id);

            if (error) throw error;

            notify.success('Parcela atualizada com sucesso!');
            closeEditing();
            cacheInvalidate('credit_sales');
            fetchSalesWithInstallments();
        } catch (error: unknown) {
            console.error('Erro ao atualizar parcela:', error);
            notify.error('Erro ao atualizar parcela', { description: mensagemDeErro(error) });
        }
    };

    const handleTogglePaid = async (installment: Installment) => {
        try {
            const vaiPagar = !installment.pago;
            const jaPago = roundMoney(Number(installment.valor_pago ?? 0));
            const saldo = roundMoney(Number(installment.saldo_devedor ?? installment.valor_parcela));

            // Os dois sentidos do botão mexem em dinheiro, então os dois viram linha no
            // histórico: quitar cobre o saldo que faltava; reabrir devolve tudo à dívida.
            let registro: string | null = null;
            if (vaiPagar && saldo > 0) {
                registro = registroQuitacao(saldo);
            } else if (!vaiPagar && jaPago > 0) {
                registro = registroEstorno(jaPago);
            }

            const { error } = await supabase
                .from('parcelas_venda')
                .update({
                    pago: vaiPagar,
                    data_pagamento: vaiPagar ? todayLocalISO() : null,
                    ...(registro ? { observacoes: anexarObservacao(installment.observacoes, registro) } : {}),
                })
                .eq('id', installment.id);

            if (error) throw error;

            cacheInvalidate('credit_sales');
            fetchSalesWithInstallments();
        } catch (error: unknown) {
            console.error('Erro ao atualizar pagamento:', error);
            notify.error('Erro ao atualizar pagamento', { description: mensagemDeErro(error) });
        }
    };

    const closeAbatimento = () => {
        setAbatendo(null);
        setAbatimentoValor('');
    };

    // `observacoes` é o único histórico que a parcela tem — decidimos guardar só o
    // acumulado em valor_pago, sem tabela de pagamentos. Por isso TODO evento de
    // dinheiro precisa deixar linha aqui, inclusive os que reduzem o pago: um log que
    // só cresce de um lado passa a contradizer o número e engana quem lê.
    // Os geradores vivem em lib/format junto do filtro que mantém esse log FORA do
    // recibo da cliente.

    // As parcelas que podem receber este pagamento: a que foi aberta e as seguintes
    // ainda em aberto, na ordem de vencimento.
    const filaDoAbatimento = (alvo: Installment): Installment[] => {
        const venda = sales.find(s => s.id === alvo.venda_id);
        if (!venda) return [alvo];

        const abertas = venda.parcelas
            .filter(p => !p.pago)
            .sort((a, b) =>
                a.data_vencimento.localeCompare(b.data_vencimento) ||
                a.numero_parcela - b.numero_parcela);

        const i = abertas.findIndex(p => p.id === alvo.id);
        return i >= 0 ? abertas.slice(i) : [alvo];
    };

    // Registra o pagamento, cascateando pelas parcelas seguintes quando sobra troco.
    // Quem decide se cada parcela virou paga é o trigger no banco, quando o valor_pago
    // alcança o valor_parcela — por isso aqui não se escreve `pago` nem `data_pagamento`.
    const handleAbater = async () => {
        if (!abatendo) return;

        const valor = roundMoney(parseFloat(abatimentoValor.replace(',', '.')));
        if (!Number.isFinite(valor) || valor <= 0) {
            notify.warning('Informe um valor maior que zero.');
            return;
        }

        const fila = filaDoAbatimento(abatendo);
        const { plano, sobra } = distribuirPagamento(valor, fila);
        const totalEmAberto = roundMoney(fila.reduce((s, p) => s + Number(p.saldo_devedor), 0));

        if (sobra > 0) {
            notify.warning('Valor maior do que a cliente deve.', {
                description: `Desta parcela em diante o total em aberto é ${formatCurrency(totalEmAberto)}.`,
            });
            return;
        }

        setSalvandoAbatimento(true);
        let aplicadas = 0;
        try {
            // Uma atualização por parcela. Cada uma é atômica no banco; se a segunda
            // falhar, a primeira continua válida — por isso o erro informa quantas
            // entraram, em vez de deixar a dona no escuro sobre o que foi gravado.
            for (const item of plano) {
                const novoValorPago = roundMoney(Number(item.parcela.valor_pago) + item.aplicar);
                const { error } = await supabase
                    .from('parcelas_venda')
                    .update({
                        valor_pago: novoValorPago,
                        observacoes: anexarObservacao(item.parcela.observacoes, registroAbatimento(item.aplicar)),
                    })
                    .eq('id', item.parcela.id);

                if (error) throw error;
                aplicadas++;
            }

            const quitadas = plano.filter(p => p.novoSaldo === 0).length;
            const emAberto = plano.find(p => p.novoSaldo > 0);
            notify.success(
                plano.length > 1
                    ? `Pagamento distribuído em ${plano.length} parcelas`
                    : quitadas === 1 ? 'Parcela quitada!' : 'Abatimento registrado',
                {
                    description: emAberto
                        ? `${quitadas > 0 ? `${quitadas} quitada(s). ` : ''}Saldo restante na ${emAberto.parcela.numero_parcela}ª: ${formatCurrency(emAberto.novoSaldo)}`
                        : undefined,
                }
            );
            closeAbatimento();
            cacheInvalidate('credit_sales');
            fetchSalesWithInstallments();
        } catch (error) {
            const mensagem = error instanceof Error ? error.message : String(error);
            console.error('Erro ao registrar abatimento:', error);
            notify.error(
                aplicadas > 0
                    ? `Erro após gravar ${aplicadas} de ${plano.length} parcelas`
                    : 'Erro ao registrar abatimento',
                { description: mensagem }
            );
            // Recarrega mesmo em erro: o que entrou precisa aparecer na tela.
            cacheInvalidate('credit_sales');
            fetchSalesWithInstallments();
        } finally {
            setSalvandoAbatimento(false);
        }
    };

    const handleDeleteSale = async (saleId: string, clientName: string) => {
        const ok = await notify.confirm({
            title: `Excluir venda de ${clientName}?`,
            description: 'Isto exclui a venda, todas as parcelas associadas e os itens vendidos. Essa ação não pode ser desfeita.',
            confirmText: 'Excluir venda',
            tone: 'danger',
        });

        if (!ok) return;

        try {
            const { error } = await supabase
                .from('vendas')
                .delete()
                .eq('id', saleId);

            if (error) throw error;

            notify.success('Venda excluída com sucesso!');
            cacheInvalidate('credit_sales');
            fetchSalesWithInstallments();
        } catch (error: unknown) {
            console.error('Erro ao excluir venda:', error);
            notify.error('Erro ao excluir venda', { description: mensagemDeErro(error) });
        }
    };

    // Captura o recibo como PNG. Renderiza o <SaleReceipt> sob demanda,
    // aguarda 2 frames para garantir que está no DOM, captura, e desmonta.
    // Motor primário: html-to-image, que serializa SÓ o nó do recibo — o
    // html2canvas clonava o documento inteiro (190 cards) e congelava a página.
    const captureReceipt = async (sale: SaleWithInstallments): Promise<Blob> => {
        setCapturingSale(sale);
        // Espera o React montar o componente
        await new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
        try {
            const el = document.getElementById(`receipt-${sale.id}`);
            if (!el) {
                throw new Error('Elemento do recibo não foi montado a tempo.');
            }

            // Garante que o logo terminou de carregar/decodificar (barato; cacheado).
            await Promise.all(
                Array.from(el.querySelectorAll('img')).map((img) =>
                    img.complete ? Promise.resolve() : img.decode().catch(() => undefined)
                )
            );

            try {
                const fastBlob = await toBlob(el, {
                    pixelRatio: 2,
                    backgroundColor: '#ffffff',
                    skipFonts: true, // recibo usa só fontes de sistema
                    // Aplicado ao CLONE: neutraliza o position:absolute/left:-9999px
                    // do nó vivo para o clone não sair do viewBox do SVG.
                    style: {
                        position: 'static',
                        left: '0',
                        top: '0',
                        boxShadow: 'none',
                    },
                });
                if (fastBlob) return fastBlob; // toBlob pode resolver null — trata como falha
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
                    const clone = doc.getElementById(`receipt-${sale.id}`);
                    if (clone) {
                        clone.style.position = 'static';
                        clone.style.left = '0';
                        clone.style.top = '0';
                    }
                }
            });
            const blob = await new Promise<Blob | null>((r) => {
                canvas.toBlob((b) => r(b), 'image/png');
            });
            if (!blob) {
                throw new Error('Falha ao converter canvas em imagem.');
            }
            return blob;
        } finally {
            // Desmonta o recibo assim que termina (mesmo em caso de erro)
            setCapturingSale(null);
        }
    };

    const handleDownloadReceipt = async (sale: SaleWithInstallments) => {
        if (busyRef.current) return; // já existe uma captura em andamento
        busyRef.current = true;
        setSharingSaleId(sale.id);
        setSharingAction('download');
        const tid = notify.loading('Gerando resumo da venda…');
        try {
            const blob = await captureReceipt(sale);

            const clientName = sale.cliente.nome.replace(/\s/g, '_').replace(/[^a-zA-Z0-9_]/g, '');
            const date = new Date(sale.data_venda).toLocaleDateString('pt-BR').replace(/\//g, '-');
            triggerPngDownload(blob, `resumo_venda_${clientName}_${date}.png`);

            notify.success('Resumo baixado com sucesso!');
        } catch (error: unknown) {
            console.error('Erro ao gerar resumo:', error);
            notify.error('Erro ao gerar resumo', { description: mensagemDeErro(error, 'tente novamente') });
        } finally {
            notify.dismiss(tid);
            busyRef.current = false;
            setSharingSaleId(null);
            setSharingAction(null);
        }
    };

    const fetchClientPhoneDigits = async (sale: SaleWithInstallments): Promise<string> => {
        const { data } = await supabase
            .from('clientes')
            .select('telefone')
            .eq('id', sale.cliente_id)
            .maybeSingle();
        return data?.telefone ? normalizePhone(data.telefone) : '';
    };

    const handleShareWhatsApp = async (sale: SaleWithInstallments) => {
        // Trava de reentrância + feedback imediato (spinner no botão + toast).
        if (busyRef.current) return;
        busyRef.current = true;
        setSharingSaleId(sale.id);
        setSharingAction('share');
        const tid = notify.loading('Gerando resumo da venda…');

        // Detecção síncrona no momento do clique.
        let canShareFiles = false;
        try {
            canShareFiles =
                typeof navigator.share === 'function' &&
                typeof navigator.canShare === 'function' &&
                navigator.canShare({ files: [new File(['x'], 'x.png', { type: 'image/png' })] });
        } catch {
            canShareFiles = false;
        }

        // Captura (rápida com html-to-image). Spinner some assim que termina.
        let blob: Blob;
        try {
            blob = await captureReceipt(sale);
        } catch (err) {
            console.error('Erro ao gerar imagem do recibo:', err);
            notify.error('Não consegui gerar o resumo', {
                description: err instanceof Error ? err.message : 'erro desconhecido'
            });
            return; // finally abaixo limpa o estado
        } finally {
            notify.dismiss(tid);
            busyRef.current = false;
            setSharingSaleId(null);
            setSharingAction(null);
        }

        const clientName = sale.cliente.nome.replace(/\s/g, '_').replace(/[^a-zA-Z0-9_]/g, '');
        const fileName = `resumo_${clientName}.png`;
        // formatCurrency em vez de toFixed(2): este texto vai para a cliente, e
        // `toFixed` escreve "R$ 200.00" com ponto — em português o separador é vírgula.
        // "Obrigada" no feminino: quem manda a mensagem é a dona da loja.
        // Com saldo em aberto, a chave PIX vai no fim, sozinha na linha, para a
        // cliente copiar (a imagem mostra a chave, mas não deixa copiar).
        const textoPadrao = `Olá ${sale.cliente.nome}! Segue o resumo da sua compra de ${formatCurrency(sale.valor_total)}. — Obrigada, Deus abençoe!`
            + (sale.totalPendente > 0.009 ? `\n\n${textoPixParaLegenda(window.location.origin)}` : '');

        try {
            // ============== RAMO A: share nativo de arquivos (celular) ==============
            if (canShareFiles) {
                const file = new File([blob], fileName, { type: 'image/png' });
                const shareData = {
                    files: [file],
                    title: 'Resumo de Venda — Rubia Joias',
                    text: textoPadrao
                };

                // Tentativa 1: com a captura rápida, a ativação do clique original
                // normalmente ainda está viva (janela de ~5s do navegador).
                try {
                    await navigator.share(shareData);
                    return; // sucesso
                } catch (err) {
                    // Usuária fechou o share sheet: não é erro.
                    if (err instanceof Error && err.name === 'AbortError') return;
                    console.warn('navigator.share falhou (ativação expirada?), renovando gesto:', err);
                }

                // Renova o gesto: o clique em "Enviar" no ConfirmDialog resolve a
                // Promise de forma síncrona dentro do onClick — a continuação roda
                // no MESMO task do clique, com ativação transitória fresca.
                // (Nenhum await entre o confirm e o share!)
                const ok = await notify.confirm({
                    title: 'Resumo pronto!',
                    description: 'Toque em Enviar e escolha o WhatsApp.',
                    confirmText: 'Enviar',
                    cancelText: 'Agora não',
                });
                if (!ok) return;

                try {
                    await navigator.share(shareData); // gesto fresco do botão Enviar
                    return;
                } catch (err) {
                    if (err instanceof Error && err.name === 'AbortError') return;
                    console.warn('navigator.share falhou 2x, caindo para download + wa.me:', err);
                }

                // Fallback final do ramo A: download + navegação na própria aba
                // (window.location.href nunca cai no bloqueador de pop-up).
                triggerPngDownload(blob, fileName);
                const phoneDigits = await fetchClientPhoneDigits(sale);
                if (phoneDigits.length >= 10) {
                    notify.info('Abrindo o WhatsApp…', {
                        description: 'O resumo foi baixado — anexe a imagem na conversa.',
                        duration: 8000,
                    });
                    window.location.href = `https://wa.me/55${phoneDigits}?text=${encodeURIComponent(textoPadrao)}`;
                } else {
                    notify.warning('Resumo baixado', {
                        description: 'Cliente sem telefone cadastrado — abra o WhatsApp e anexe o PNG baixado.',
                        duration: 8000,
                    });
                }
                return;
            }

            // ===== RAMO B: sem share de arquivos (ex.: Firefox desktop) =====
            // Telefone e clipboard ANTES do confirm — não pode haver await
            // entre o clique no Confirmar e o window.open.
            const phoneDigits = await fetchClientPhoneDigits(sale);
            const hasPhone = phoneDigits.length >= 10;

            let copied = false;
            if (typeof navigator.clipboard !== 'undefined' && typeof window.ClipboardItem !== 'undefined') {
                try {
                    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
                    copied = true;
                } catch (err) {
                    console.warn('Clipboard falhou, caindo para download:', err);
                }
            }
            if (!copied) triggerPngDownload(blob, fileName);

            const ok = await notify.confirm({
                title: 'Resumo pronto!',
                description: copied
                    ? 'Imagem copiada — no WhatsApp Web, cole na conversa com Ctrl+V.'
                    : 'Resumo baixado em PNG — anexe a imagem na conversa.',
                confirmText: 'Abrir WhatsApp',
                cancelText: 'Agora não',
            });
            if (!ok) return;

            const message = copied ? `${textoPadrao}\n\n(📎 cole a imagem aqui com Ctrl+V)` : textoPadrao;
            const waUrl = hasPhone
                ? `https://wa.me/55${phoneDigits}?text=${encodeURIComponent(message)}`
                : 'https://web.whatsapp.com/';

            // Gesto fresco do botão "Abrir WhatsApp" → window.open permitido.
            // NÃO passar 'noopener' nas features: faria window.open retornar null.
            const win = window.open(waUrl, '_blank');
            if (!win) {
                window.location.href = waUrl; // pop-ups bloqueados à força → mesma aba
            }

            notify.success(copied ? 'Imagem copiada!' : 'Resumo baixado!', {
                description: hasPhone
                    ? (copied ? 'A conversa já abre — Ctrl+V para colar e Enter para enviar.' : 'A conversa já abre — anexe o PNG baixado.')
                    : (copied ? 'Selecione a conversa, Ctrl+V para colar e Enter para enviar.' : 'Selecione a conversa e anexe o PNG baixado.'),
                duration: 10000,
            });
        } catch (err) {
            console.error('Erro ao compartilhar no WhatsApp:', err);
            notify.error('Erro ao compartilhar', { description: err instanceof Error ? err.message : 'tente novamente' });
        }
    };

    const handleRenegotiate = async () => {
        if (!renegotiating) return;

        const downPayment = roundMoney(renegotiationForm.downPayment);
        const newInstallments = renegotiationForm.newInstallments;
        const saldoPendente = roundMoney(renegotiating.totalPendente);

        if (!Number.isFinite(newInstallments) || newInstallments < 1) {
            notify.warning('Número de parcelas inválido.');
            return;
        }
        if (downPayment < 0) {
            notify.warning('Entrada não pode ser negativa.');
            return;
        }
        if (downPayment > saldoPendente) {
            notify.warning('Entrada não pode ser maior que o saldo pendente!');
            return;
        }

        const novoSaldo = roundMoney(saldoPendente - downPayment);
        const valores = splitInstallments(novoSaldo, newInstallments);

        const ok = await notify.confirm({
            title: 'Confirmar renegociação?',
            description:
                `Saldo pendente: ${formatCurrency(saldoPendente)}\n` +
                `Entrada: ${formatCurrency(downPayment)}\n` +
                `Novas parcelas: ${newInstallments}× de ~${formatCurrency((valores[0] || 0))}\n\n` +
                `As parcelas antigas não pagas serão canceladas.`,
            confirmText: 'Renegociar',
        });

        if (!ok) return;

        try {
            const today = todayLocalISO();
            const dataRenegociacao = new Date().toLocaleDateString('pt-BR');

            // 1. Cancelar parcelas antigas não pagas
            const { error: cancelError } = await supabase
                .from('parcelas_venda')
                .update({
                    pago: true,
                    data_pagamento: today,
                    observacoes: `Cancelada - Renegociação em ${dataRenegociacao}`
                })
                .eq('venda_id', renegotiating.id)
                .eq('pago', false);

            if (cancelError) throw cancelError;

            // 2. Criar parcela de entrada (se houver).
            //    Mantemos o offset 9000 para não colidir com a numeração original 1..N
            //    (e evitar duplicar numero_parcela=0 caso a venda original já tenha tido entrada).
            if (downPayment > 0) {
                const { error: entradaError } = await supabase
                    .from('parcelas_venda')
                    .insert([{
                        venda_id: renegotiating.id,
                        numero_parcela: 9000,
                        valor_parcela: downPayment,
                        data_vencimento: today,
                        data_pagamento: today,
                        pago: true,
                        observacoes: `Entrada - Renegociação ${dataRenegociacao}`
                    }]);

                if (entradaError) throw entradaError;
            }

            // 3. Criar novas parcelas com split sem perda de centavos
            const novasParcelas = [];
            const dataBase = new Date();
            for (let i = 1; i <= newInstallments; i++) {
                const dataVencimento = new Date(dataBase);
                dataVencimento.setMonth(dataVencimento.getMonth() + i);
                const yyyy = dataVencimento.getFullYear();
                const mm = String(dataVencimento.getMonth() + 1).padStart(2, '0');
                const dd = String(dataVencimento.getDate()).padStart(2, '0');

                novasParcelas.push({
                    venda_id: renegotiating.id,
                    numero_parcela: 9000 + i,
                    valor_parcela: valores[i - 1],
                    data_vencimento: `${yyyy}-${mm}-${dd}`,
                    pago: false,
                    observacoes: `Renegociação ${dataRenegociacao}`
                });
            }

            const { error: parcelasError } = await supabase
                .from('parcelas_venda')
                .insert(novasParcelas);

            if (parcelasError) throw parcelasError;

            notify.success('Venda renegociada com sucesso!');
            closeRenegotiation();
            cacheInvalidate('credit_sales');
            fetchSalesWithInstallments();
        } catch (error: unknown) {
            console.error('Erro ao renegociar venda:', error);
            notify.error('Erro ao renegociar venda', { description: mensagemDeErro(error) });
        }
    };

    const isOverdue = (installment: Installment) => {
        if (installment.pago) return false;
        return installment.data_vencimento < todayLocalISO();
    };


    const formatDate = (dateString: string) => {
        if (!dateString) return '';
        const cleanDate = dateString.split('T')[0];
        const [year, month, day] = cleanDate.split('-');
        return `${day}/${month}/${year}`;
    };

    if (loading) {
        return (
            <div className="flex items-center justify-center h-64">
                <p className="text-gray-500">Carregando vendas parceladas...</p>
            </div>
        );
    }

    // Filtrar vendas: aba selecionada + busca por nome do cliente (sem acentos)
    const needle = stripAccents(searchTerm.trim().toLowerCase());
    const filteredSales = sales.filter(sale => {
        if (filter === 'DEVENDO' && !estaDevendo(sale.totalPendente)) return false;
        if (filter === 'PARCELADAS' && sale.forma_pagamento !== 'FIADO') return false;
        if (filter === 'AVISTA' && sale.forma_pagamento === 'FIADO') return false;
        if (needle !== '' && !stripAccents(sale.cliente.nome.toLowerCase()).includes(needle)) return false;
        return true;
    });

    // Helper para determinar se é venda à vista
    const isAVista = (sale: Sale) => sale.forma_pagamento !== 'FIADO';

    if (sales.length === 0) {
        return (
            <div>
                <h2 className="text-3xl font-bold text-gray-800 mb-6">Crediário</h2>
                <div className="bg-white p-12 rounded-lg shadow-md text-center">
                    <AlertCircle className="w-16 h-16 text-gray-400 mx-auto mb-4" />
                    <p className="text-gray-600 text-lg">Nenhuma venda encontrada</p>
                    <p className="text-gray-400 mt-2">Todas as vendas aparecerão aqui para rastreabilidade</p>
                </div>
            </div>
        );
    }

    return (
        <div>
            <h2 className="text-3xl font-bold text-gray-800 mb-6">Crediário</h2>

            {/* Filtros */}
            <div className="bg-white p-4 rounded-lg shadow-md mb-6">
                <div className="flex flex-wrap gap-2">
                    <button
                        onClick={() => setFilter('DEVENDO')}
                        className={`px-4 py-2 rounded-md font-medium transition-colors ${filter === 'DEVENDO'
                            ? 'bg-pink-600 text-white'
                            : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                            }`}
                    >
                        Devendo ({sales.filter(s => estaDevendo(s.totalPendente)).length})
                    </button>
                    <button
                        onClick={() => setFilter('TODAS')}
                        className={`px-4 py-2 rounded-md font-medium transition-colors ${filter === 'TODAS'
                            ? 'bg-pink-600 text-white'
                            : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                            }`}
                    >
                        Todas ({sales.length})
                    </button>
                    <button
                        onClick={() => setFilter('PARCELADAS')}
                        className={`px-4 py-2 rounded-md font-medium transition-colors ${filter === 'PARCELADAS'
                            ? 'bg-pink-600 text-white'
                            : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                            }`}
                    >
                        Parceladas ({sales.filter(s => s.forma_pagamento === 'FIADO').length})
                    </button>
                    <button
                        onClick={() => setFilter('AVISTA')}
                        className={`px-4 py-2 rounded-md font-medium transition-colors ${filter === 'AVISTA'
                            ? 'bg-pink-600 text-white'
                            : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                            }`}
                    >
                        À Vista ({sales.filter(s => s.forma_pagamento !== 'FIADO').length})
                    </button>
                </div>
                <div className="relative mt-3">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input
                        type="text"
                        value={searchTerm}
                        onChange={e => setSearchTerm(e.target.value)}
                        placeholder="Buscar pelo nome do cliente..."
                        className="w-full pl-10 pr-10 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-pink-500"
                    />
                    {searchTerm && (
                        <button
                            type="button"
                            onClick={() => setSearchTerm('')}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 p-1"
                            title="Limpar busca"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    )}
                </div>
            </div>

            {filteredSales.length === 0 ? (
                <div className="bg-white p-12 rounded-lg shadow-md text-center">
                    <AlertCircle className="w-16 h-16 text-gray-400 mx-auto mb-4" />
                    <p className="text-gray-600 text-lg">
                        {needle !== ''
                            ? `Nenhuma venda encontrada para "${searchTerm.trim()}"`
                            : filter === 'DEVENDO'
                                ? 'Ninguém está devendo'
                                : 'Nenhuma venda encontrada neste filtro'}
                    </p>
                    {needle !== '' && filter === 'DEVENDO' && (
                        <button
                            type="button"
                            onClick={() => setFilter('TODAS')}
                            className="mt-4 px-4 py-2 rounded-md bg-pink-600 text-white font-medium hover:bg-pink-700"
                        >
                            Procurar em Todas
                        </button>
                    )}
                </div>
            ) : (
                <div className="space-y-4">
                    {filteredSales.map((sale) => (
                        <div key={sale.id} className="bg-white rounded-lg shadow-md overflow-hidden">
                            <div
                                onClick={() => setExpandedSale(expandedSale === sale.id ? null : sale.id)}
                                className="p-4 cursor-pointer hover:bg-gray-50 transition-colors"
                            >
                                <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                                    <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                                        <div className="flex items-center gap-2">
                                            <User className="w-5 h-5 text-pink-600" />
                                            <div>
                                                <p className="text-sm text-gray-500">Cliente</p>
                                                <div className="flex items-center gap-2">
                                                    <p className="font-semibold text-gray-800">{sale.cliente.nome}</p>
                                                    {isAVista(sale) && (
                                                        <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded font-medium">
                                                            À Vista
                                                        </span>
                                                    )}
                                                    {!isAVista(sale) && (
                                                        <span className="text-xs bg-orange-100 text-orange-700 px-2 py-0.5 rounded font-medium">
                                                            Parcelado
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <Calendar className="w-5 h-5 text-pink-600" />
                                            <div>
                                                <p className="text-sm text-gray-500">Data da Venda</p>
                                                <p className="font-semibold text-gray-800">{formatDate(sale.data_venda)}</p>
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <DollarSign className="w-5 h-5 text-pink-600" />
                                            <div>
                                                <p className="text-sm text-gray-500">Valor Total</p>
                                                <p className="font-semibold text-gray-800">{formatCurrency(sale.valor_total)}</p>
                                            </div>
                                        </div>
                                        <div>
                                            <p className="text-sm text-gray-500 mb-1">Status</p>
                                            <div className="flex flex-wrap gap-2 text-xs">
                                                <span className="bg-green-100 text-green-700 px-2 py-1 rounded">
                                                    Pago: {formatCurrency(sale.totalPago)}
                                                </span>
                                                <span className="bg-red-100 text-red-700 px-2 py-1 rounded">
                                                    Pendente: {formatCurrency(sale.totalPendente)}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2 self-end md:self-auto">
                                        {sale.totalPendente > 0 && (
                                            <button
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setRenegotiating(sale);
                                                    setRenegotiationForm({ downPayment: 0, newInstallments: 3 });
                                                }}
                                                className="p-2 text-orange-600 hover:bg-orange-50 rounded-lg transition-colors"
                                                title="Renegociar venda"
                                            >
                                                <RefreshCw className="w-5 h-5" />
                                            </button>
                                        )}
                                        <button
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handleShareWhatsApp(sale);
                                            }}
                                            disabled={sharingSaleId !== null}
                                            className="p-2 text-green-600 hover:bg-green-50 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                            title="Compartilhar no WhatsApp"
                                        >
                                            {sharingSaleId === sale.id && sharingAction === 'share' ? (
                                                <Loader2 className="w-5 h-5 animate-spin" />
                                            ) : (
                                                <MessageCircle className="w-5 h-5" />
                                            )}
                                        </button>
                                        <button
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handleDownloadReceipt(sale);
                                            }}
                                            disabled={sharingSaleId !== null}
                                            className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                            title="Baixar resumo em PNG"
                                        >
                                            {sharingSaleId === sale.id && sharingAction === 'download' ? (
                                                <Loader2 className="w-5 h-5 animate-spin" />
                                            ) : (
                                                <Download className="w-5 h-5" />
                                            )}
                                        </button>
                                        <button
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handleDeleteSale(sale.id, sale.cliente.nome);
                                            }}
                                            className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                            title="Excluir venda"
                                        >
                                            <Trash2 className="w-5 h-5" />
                                        </button>
                                        {expandedSale === sale.id ? (
                                            <ChevronUp className="w-6 h-6 text-gray-400" />
                                        ) : (
                                            <ChevronDown className="w-6 h-6 text-gray-400" />
                                        )}
                                    </div>
                                </div>
                            </div>

                            {expandedSale === sale.id && (
                                <div className="border-t border-gray-200 p-4 bg-gray-50">
                                    <h4 className="font-semibold text-gray-800 mb-4">
                                        Parcelas ({sale.parcelas.length}x)
                                    </h4>
                                    <div className="space-y-2">
                                        {sale.parcelas.map((installment) => (
                                            <div
                                                key={installment.id}
                                                className={`bg-white p-3 rounded-md border ${installment.pago
                                                    ? 'border-green-200'
                                                    : isOverdue(installment)
                                                        ? 'border-red-300 bg-red-50'
                                                        : 'border-gray-200'
                                                    }`}
                                            >
                                                {editingInstallment?.id === installment.id ? (
                                                    <div className="space-y-3">
                                                        <div className="grid grid-cols-3 gap-3">
                                                            <div>
                                                                <label className="block text-xs text-gray-600 mb-1">Valor</label>
                                                                <input
                                                                    type="number"
                                                                    step="0.01"
                                                                    value={editForm.valor_parcela}
                                                                    onChange={(e) => setEditForm({ ...editForm, valor_parcela: e.target.value })}
                                                                    className="w-full px-2 py-1 border rounded text-sm"
                                                                />
                                                            </div>
                                                            <div>
                                                                <label className="block text-xs text-gray-600 mb-1">Vencimento</label>
                                                                <input
                                                                    type="date"
                                                                    value={editForm.data_vencimento}
                                                                    onChange={(e) => setEditForm({ ...editForm, data_vencimento: e.target.value })}
                                                                    className="w-full px-2 py-1 border rounded text-sm"
                                                                />
                                                            </div>
                                                            <div className="flex items-end">
                                                                <label className="flex items-center gap-2 cursor-pointer">
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={editForm.pago}
                                                                        onChange={(e) => setEditForm({ ...editForm, pago: e.target.checked })}
                                                                        className="w-4 h-4"
                                                                    />
                                                                    <span className="text-sm">Pago</span>
                                                                </label>
                                                            </div>
                                                        </div>
                                                        <div className="flex gap-2">
                                                            <button
                                                                onClick={handleSaveInstallment}
                                                                className="bg-green-600 text-white px-3 py-1 rounded text-sm hover:bg-green-700"
                                                            >
                                                                Salvar
                                                            </button>
                                                            <button
                                                                onClick={closeEditing}
                                                                className="bg-gray-300 text-gray-700 px-3 py-1 rounded text-sm hover:bg-gray-400"
                                                            >
                                                                Cancelar
                                                            </button>
                                                        </div>
                                                    </div>
                                                ) : (
                                                    <div className="flex items-center justify-between gap-2">
                                                        {/* flex-wrap: o selo de pagamento parcial é comprido e,
                                                            sem isso, espreme o valor e o vencimento. No celular
                                                            — que é onde a dona trabalha — a linha quebrava feio. */}
                                                        <div className="flex items-center flex-wrap gap-x-4 gap-y-1 min-w-0">
                                                            <span className="text-sm font-semibold text-gray-700">
                                                                {installment.numero_parcela}ª parcela
                                                            </span>
                                                            <span className="text-sm font-bold text-gray-800">
                                                                {formatCurrency(Number(installment.valor_parcela))}
                                                            </span>
                                                            {!installment.pago && Number(installment.valor_pago) > 0 && (
                                                                <span className="text-xs bg-amber-100 text-amber-800 font-semibold px-2 py-0.5 rounded-full whitespace-nowrap">
                                                                    {/* Data curta (dd/MM): o ano deixa o selo longo demais
                                                                        e a parcela é sempre do ano corrente na prática. */}
                                                                    pago {formatCurrency(Number(installment.valor_pago))}
                                                                    {installment.data_pagamento && ` em ${formatDate(installment.data_pagamento).slice(0, 5)}`}
                                                                    {' · '}falta {formatCurrency(Number(installment.saldo_devedor))}
                                                                </span>
                                                            )}
                                                            {installment.numero_parcela === 0 ? (
                                                                <span className="text-sm text-green-600 font-semibold">Entrada</span>
                                                            ) : (
                                                                <span className="text-sm text-gray-600">
                                                                    Vencimento: {formatDate(installment.data_vencimento)}
                                                                </span>
                                                            )}
                                                            {installment.pago && installment.data_pagamento && (
                                                                <span className="text-xs text-green-600">
                                                                    Pago em: {formatDate(installment.data_pagamento)}
                                                                </span>
                                                            )}
                                                            {isOverdue(installment) && (
                                                                <span className="text-xs text-red-600 font-semibold">ATRASADA</span>
                                                            )}
                                                        </div>
                                                        <div className="flex items-center gap-2">
                                                            {!installment.pago && (
                                                                <button
                                                                    onClick={() => {
                                                                        setAbatendo(installment);
                                                                        setAbatimentoValor('');
                                                                    }}
                                                                    className="p-1.5 text-amber-600 hover:bg-amber-50 rounded transition-colors"
                                                                    title="Abater um valor (pagamento parcial)"
                                                                >
                                                                    <Banknote className="w-4 h-4" />
                                                                </button>
                                                            )}
                                                            <button
                                                                onClick={() => handleEditInstallment(installment)}
                                                                className="p-1.5 text-blue-600 hover:bg-blue-50 rounded transition-colors"
                                                                title="Editar parcela"
                                                            >
                                                                <Edit2 className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                onClick={() => handleTogglePaid(installment)}
                                                                className={`p-1.5 rounded transition-colors ${installment.pago
                                                                    ? 'text-red-600 hover:bg-red-50'
                                                                    : 'text-green-600 hover:bg-green-50'
                                                                    }`}
                                                                title={installment.pago ? 'Marcar como não paga' : 'Marcar como paga'}
                                                            >
                                                                {installment.pago ? (
                                                                    <X className="w-4 h-4" />
                                                                ) : (
                                                                    <Check className="w-4 h-4" />
                                                                )}
                                                            </button>
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            )}

            {/* Recibo renderizado sob demanda (só quando captura imagem) */}
            {capturingSale && <SaleReceipt sale={capturingSale} />}

            {/* Modal de Abatimento (pagamento parcial de uma parcela) */}
            {abatendo && (() => {
                const saldo = roundMoney(Number(abatendo.saldo_devedor));
                const fila = filaDoAbatimento(abatendo);
                const totalEmAberto = roundMoney(fila.reduce((s, p) => s + Number(p.saldo_devedor), 0));
                const digitado = roundMoney(parseFloat(abatimentoValor.replace(',', '.')));
                const temValor = Number.isFinite(digitado) && digitado > 0;
                const { plano, sobra } = temValor
                    ? distribuirPagamento(digitado, fila)
                    : { plano: [] as AplicacaoPagamento[], sobra: 0 };
                const valido = temValor && sobra === 0;

                return (
                    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
                        <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full">
                            <div className="p-6 border-b border-gray-200 flex items-center justify-between">
                                <div>
                                    <h3 className="text-lg font-bold text-gray-800">Abater valor</h3>
                                    <p className="text-sm text-gray-500">
                                        {abatendo.numero_parcela}ª parcela · vence {formatDate(abatendo.data_vencimento)}
                                    </p>
                                </div>
                                <button onClick={closeAbatimento} className="text-gray-400 hover:text-gray-600">
                                    <X className="w-5 h-5" />
                                </button>
                            </div>

                            <div className="p-6 space-y-4">
                                <div className="bg-gray-50 rounded-lg p-4 text-sm space-y-1">
                                    <div className="flex justify-between text-gray-600">
                                        <span>Valor da parcela:</span>
                                        <span>{formatCurrency(Number(abatendo.valor_parcela))}</span>
                                    </div>
                                    <div className="flex justify-between text-gray-600">
                                        <span>Já pago:</span>
                                        <span>{formatCurrency(Number(abatendo.valor_pago))}</span>
                                    </div>
                                    <div className="flex justify-between font-bold text-gray-800 pt-1 border-t border-gray-200">
                                        <span>Saldo atual:</span>
                                        <span>{formatCurrency(saldo)}</span>
                                    </div>
                                </div>

                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">
                                        Quanto a cliente está pagando agora?
                                    </label>
                                    <input
                                        type="number"
                                        step="0.01"
                                        min="0"
                                        max={totalEmAberto}
                                        autoFocus
                                        value={abatimentoValor}
                                        onChange={(e) => setAbatimentoValor(e.target.value)}
                                        placeholder="0,00"
                                        className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-pink-500 focus:border-transparent"
                                    />
                                    <div className="mt-2 flex flex-wrap gap-4">
                                        <button
                                            type="button"
                                            onClick={() => setAbatimentoValor(saldo.toFixed(2))}
                                            className="text-xs text-pink-600 hover:text-pink-700 font-semibold"
                                        >
                                            Quitar esta parcela ({formatCurrency(saldo)})
                                        </button>
                                        {fila.length > 1 && (
                                            <button
                                                type="button"
                                                onClick={() => setAbatimentoValor(totalEmAberto.toFixed(2))}
                                                className="text-xs text-pink-600 hover:text-pink-700 font-semibold"
                                            >
                                                Quitar tudo ({formatCurrency(totalEmAberto)})
                                            </button>
                                        )}
                                    </div>
                                    {fila.length > 1 && (
                                        <p className="mt-2 text-xs text-gray-500">
                                            Pode digitar mais que esta parcela: o troco desce para as seguintes.
                                        </p>
                                    )}
                                </div>

                                {temValor && sobra > 0 && (
                                    <div className="rounded-lg p-4 text-sm bg-red-50 text-red-800">
                                        Sobram <strong>{formatCurrency(sobra)}</strong> sem parcela para abater — desta
                                        parcela em diante a cliente deve {formatCurrency(totalEmAberto)}.
                                    </div>
                                )}

                                {valido && (
                                    <div className="rounded-lg p-4 text-sm bg-gray-50 space-y-2">
                                        <p className="font-semibold text-gray-700">Como será aplicado:</p>
                                        {plano.map(item => (
                                            <div key={item.parcela.id} className="flex justify-between items-baseline gap-3">
                                                <span className="text-gray-600">
                                                    {item.parcela.numero_parcela === 0 ? 'Entrada' : `${item.parcela.numero_parcela}ª parcela`}
                                                    <span className="text-gray-400"> · {formatCurrency(item.aplicar)}</span>
                                                </span>
                                                {item.novoSaldo === 0 ? (
                                                    <span className="text-green-700 font-semibold whitespace-nowrap">quita</span>
                                                ) : (
                                                    <span className="text-amber-700 font-semibold whitespace-nowrap">
                                                        falta {formatCurrency(item.novoSaldo)}
                                                    </span>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>

                            <div className="p-6 border-t border-gray-200 flex gap-3">
                                <button
                                    onClick={closeAbatimento}
                                    className="flex-1 px-4 py-2 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50"
                                >
                                    Cancelar
                                </button>
                                <button
                                    onClick={handleAbater}
                                    disabled={!valido || salvandoAbatimento}
                                    className="flex-1 px-4 py-2 bg-pink-600 text-white rounded-lg hover:bg-pink-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                                >
                                    {salvandoAbatimento && <Loader2 className="w-4 h-4 animate-spin" />}
                                    Registrar
                                </button>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Modal de Renegociação */}
            {renegotiating && (
                <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
                    <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full max-h-[90vh] flex flex-col">
                        <div className="p-6 border-b border-gray-200">
                            <div className="flex items-center justify-between mb-2">
                                <h3 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
                                    <RefreshCw className="w-6 h-6 text-orange-600" />
                                    Renegociar Venda
                                </h3>
                                <button
                                    onClick={closeRenegotiation}
                                    className="text-gray-400 hover:text-gray-600"
                                >
                                    <X className="w-6 h-6" />
                                </button>
                            </div>
                            <p className="text-gray-600">Cliente: <span className="font-semibold">{renegotiating.cliente.nome}</span></p>
                        </div>

                        <div className="p-6 space-y-4 overflow-y-auto flex-1">
                            {/* Saldo Pendente */}
                            <div className="bg-orange-50 border border-orange-200 rounded-lg p-4">
                                <p className="text-sm text-orange-700 mb-1">Saldo Pendente</p>
                                <p className="text-2xl font-bold text-orange-900">{formatCurrency(renegotiating.totalPendente)}</p>
                            </div>

                            {/* Entrada */}
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-2">Entrada (Opcional)</label>
                                <div className="relative">
                                    <span className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-500">R$</span>
                                    <input
                                        type="number"
                                        min="0"
                                        max={renegotiating.totalPendente}
                                        step="0.01"
                                        value={renegotiationForm.downPayment}
                                        onChange={(e) => {
                                            const value = parseFloat(e.target.value) || 0;
                                            if (value <= renegotiating.totalPendente) {
                                                setRenegotiationForm({ ...renegotiationForm, downPayment: value });
                                            }
                                        }}
                                        className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-transparent"
                                        placeholder="0.00"
                                    />
                                </div>
                                {/* Botões Rápidos */}
                                <div className="grid grid-cols-4 gap-2 mt-2">
                                    {[10, 20, 30, 50].map((percent) => (
                                        <button
                                            key={percent}
                                            type="button"
                                            onClick={() => setRenegotiationForm({
                                                ...renegotiationForm,
                                                downPayment: (renegotiating.totalPendente * percent) / 100
                                            })}
                                            className="px-2 py-1 text-xs bg-gray-100 hover:bg-gray-200 rounded-md transition-colors"
                                        >
                                            {percent}%
                                        </button>
                                    ))}
                                </div>

                                {/* Info */}
                                {renegotiationForm.downPayment > 0 && (
                                    <div className="mt-2 text-xs space-y-1">
                                        <div className="flex justify-between text-gray-600">
                                            <span>Entrada:</span>
                                            <span className="font-semibold text-green-600">{formatCurrency(renegotiationForm.downPayment)}</span>
                                        </div>
                                        <div className="flex justify-between text-gray-600">
                                            <span>Novo saldo:</span>
                                            <span className="font-semibold text-orange-600">{formatCurrency((renegotiating.totalPendente - renegotiationForm.downPayment))}</span>
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Novas Parcelas */}
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-2">Novas Parcelas</label>
                                <select
                                    value={renegotiationForm.newInstallments}
                                    onChange={(e) => setRenegotiationForm({ ...renegotiationForm, newInstallments: parseInt(e.target.value) })}
                                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-transparent"
                                >
                                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((num) => {
                                        const novoSaldo = renegotiating.totalPendente - renegotiationForm.downPayment;
                                        const valorParcela = novoSaldo / num;
                                        return (
                                            <option key={num} value={num}>
                                                {num}x de {formatCurrency(valorParcela)}
                                            </option>
                                        );
                                    })}
                                </select>
                            </div>

                            {/* Preview */}
                            <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                                <p className="text-xs font-semibold text-blue-900 mb-2">Preview:</p>
                                <div className="text-xs text-blue-800 space-y-1">
                                    {renegotiationForm.downPayment > 0 && (
                                        <p>• 1 entrada de {formatCurrency(renegotiationForm.downPayment)} (paga hoje)</p>
                                    )}
                                    <p>• {renegotiationForm.newInstallments} parcelas de {formatCurrency(((renegotiating.totalPendente - renegotiationForm.downPayment) / renegotiationForm.newInstallments))} (a pagar)</p>
                                </div>
                            </div>
                        </div>

                        <div className="p-6 bg-gray-50 flex gap-3 rounded-b-2xl shrink-0">
                            <button
                                onClick={closeRenegotiation}
                                className="flex-1 px-4 py-2 bg-gray-300 text-gray-700 rounded-lg font-medium hover:bg-gray-400 transition-colors"
                            >
                                Cancelar
                            </button>
                            <button
                                onClick={handleRenegotiate}
                                className="flex-1 px-4 py-2 bg-orange-600 text-white rounded-lg font-medium hover:bg-orange-700 transition-colors"
                            >
                                Confirmar
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default Credit;


