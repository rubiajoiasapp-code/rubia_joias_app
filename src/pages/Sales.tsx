import React, { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { mensagemDeErro } from '../lib/erro';
import { ShoppingCart, Search, QrCode, Package as PackageIcon, Trash2, CreditCard, Camera, X, ArrowDown } from 'lucide-react';
import { Scanner, type IDetectedBarcode } from '@yudiel/react-qr-scanner';
import { nowLocalISO, todayLocalISO, splitInstallments, roundMoney, formatCurrency, formatPhone } from '../lib/format';
import SaleReceipt from '../components/SaleReceipt';
import { capturarRecibo, esperarMontar } from '../lib/capturaRecibo';
import { legendaRecibo, telefoneParaRecibo } from '../lib/recibo';
import type { ClientTier } from '../lib/clientTier';
import { TIER_INFO, fetchClientTierMap } from '../lib/clientTier';
import { notify } from '../lib/notify';

interface Product {
    id: string;
    codigo: string;
    descricao: string;
    categoria: string;
    valor_venda: number;
    quantidade_estoque: number;
    image_url: string | null;
}

interface Client {
    id: string;
    nome: string;
    telefone: string | null;
}

type ReciboVenda = React.ComponentProps<typeof SaleReceipt>['sale'];
type ParcelaCriada = ReciboVenda['parcelas'][number];

interface CartItem extends Product {
    quantity: number;
}

const Sales: React.FC = () => {
    const [products, setProducts] = useState<Product[]>([]);
    const [clients, setClients] = useState<Client[]>([]);
    const [tierMap, setTierMap] = useState<Record<string, ClientTier>>({});
    const [cart, setCart] = useState<CartItem[]>([]);
    const [selectedClient, setSelectedClient] = useState<string>('');
    const [paymentMethod, setPaymentMethod] = useState<string>('PIX');
    const [installments, setInstallments] = useState<number>(1);
    const [downPayment, setDownPayment] = useState<number>(0);
    const [discount, setDiscount] = useState<number>(0);
    const [searchTerm, setSearchTerm] = useState('');
    const [qrCode, setQrCode] = useState('');
    const [showScanner, setShowScanner] = useState(false);
    const [loading, setLoading] = useState(true);

    const [processing, setProcessing] = useState(false);
    const processingRef = useRef(false);
    const mountedRef = useRef(true);
    const [showMobileCart, setShowMobileCart] = useState(false);
    // Cliente sem WhatsApp no cadastro: a Rubia digita aqui; grava no cadastro ao fechar a venda.
    const [telefoneNovo, setTelefoneNovo] = useState('');
    // Recibo montado fora da tela só durante a captura do recibo automático.
    const [reciboAuto, setReciboAuto] = useState<ReciboVenda | null>(null);

    useEffect(() => {
        mountedRef.current = true;
        fetchProducts();
        fetchClients();
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const fetchProducts = async () => {
        try {
            const { data, error } = await supabase
                .from('produtos')
                .select('id, codigo, descricao, categoria, valor_venda, quantidade_estoque, image_url')
                .gt('quantidade_estoque', 0)
                .order('descricao');

            if (error) throw error;
            if (!mountedRef.current) return;
            setProducts(data || []);
        } catch (error) {
            console.error('Error fetching products:', error);
            if (mountedRef.current) notify.error('Erro ao carregar produtos.');
        } finally {
            if (mountedRef.current) setLoading(false);
        }
    };

    const fetchClients = async () => {
        try {
            const [clientsRes, tiers] = await Promise.all([
                supabase.from('clientes').select('id, nome, telefone').order('nome'),
                fetchClientTierMap(),
            ]);

            if (clientsRes.error) throw clientsRes.error;
            if (!mountedRef.current) return;
            setClients(clientsRes.data || []);
            setTierMap(tiers);
        } catch (error) {
            console.error('Error fetching clients:', error);
        }
    };

    const addToCart = (product: Product) => {
        const existingItem = cart.find(item => item.id === product.id);

        if (existingItem) {
            if (existingItem.quantity >= product.quantidade_estoque) {
                notify.warning('Quantidade máxima em estoque atingida!');
                return;
            }
            setCart(cart.map(item =>
                item.id === product.id
                    ? { ...item, quantity: item.quantity + 1 }
                    : item
            ));
        } else {
            setCart([...cart, { ...product, quantity: 1 }]);
        }
    };

    const removeFromCart = (productId: string) => {
        setCart(cart.filter(item => item.id !== productId));
    };

    const updateQuantity = (productId: string, newQuantity: number) => {
        const product = products.find(p => p.id === productId);

        if (newQuantity < 1) {
            removeFromCart(productId);
            return;
        }

        if (product && newQuantity > product.quantidade_estoque) {
            notify.warning('Quantidade não disponível em estoque!');
            return;
        }

        setCart(cart.map(item =>
            item.id === productId
                ? { ...item, quantity: newQuantity }
                : item
        ));
    };

    const calculateTotal = () => {
        return cart.reduce((total, item) => total + (item.valor_venda * item.quantity), 0);
    };

    const calculateFinalTotal = () => {
        const subtotal = calculateTotal();
        const discountAmount = subtotal * (discount / 100);
        return subtotal - discountAmount;
    };

    const searchByQRCode = () => {
        const needle = qrCode.trim();
        if (!needle) return;

        const product = products.find(p => (p.codigo || '').trim() === needle);

        if (product) {
            addToCart(product);
            setQrCode('');
        } else {
            notify.error('Produto não encontrado', { description: 'Nenhum produto com este código QR.' });
        }
    };

    const handleScan = (result: IDetectedBarcode[]) => {
        if (result && result[0]?.rawValue) {
            const code = String(result[0].rawValue).trim();
            const product = products.find(p => (p.codigo || '').trim() === code);

            if (product) {
                addToCart(product);
                setShowScanner(false);
                notify.success(`${product.descricao} adicionado ao carrinho!`);
            } else {
                setShowScanner(false);
                notify.error('Produto não encontrado', { description: 'Nenhum produto com este código QR.' });
            }
        }
    };

    const handleScanError = (error: unknown) => {
        console.error('QR Scanner error:', error);
    };

    const filteredProducts = products.filter(product =>
        product.descricao.toLowerCase().includes(searchTerm.toLowerCase()) ||
        product.categoria.toLowerCase().includes(searchTerm.toLowerCase())
    );

    const handleFinalizeSale = async () => {
        if (processingRef.current) return;

        if (cart.length === 0) {
            notify.warning('Adicione produtos ao carrinho!');
            return;
        }

        if (!selectedClient) {
            notify.warning('Selecione um cliente!');
            return;
        }

        if (discount < 0 || discount > 100) {
            notify.warning('Desconto inválido.');
            return;
        }

        // Recibo automático: precisa do WhatsApp da cliente.
        const cliente = clients.find(c => c.id === selectedClient);
        const telefoneCadastro = telefoneParaRecibo(cliente?.telefone || '');
        const telefoneDigitado = telefoneNovo.trim() ? telefoneParaRecibo(telefoneNovo) : null;
        if (!telefoneCadastro && telefoneNovo.trim() && !telefoneDigitado) {
            notify.warning('WhatsApp da cliente incompleto', { description: 'Digite com DDD, por exemplo (73) 99962-6212.' });
            return;
        }
        const telefoneRecibo = telefoneCadastro || telefoneDigitado;
        if (!telefoneRecibo && !window.confirm('Esta cliente não tem WhatsApp no cadastro.\n\nFechar a venda SEM enviar o recibo?')) {
            return;
        }

        const total = roundMoney(calculateTotal());
        const finalTotal = roundMoney(calculateFinalTotal());
        const discountAmount = roundMoney(total - finalTotal);

        if (paymentMethod === 'FIADO') {
            if (!Number.isFinite(installments) || installments < 1) {
                notify.warning('Número de parcelas inválido.');
                return;
            }
            if (downPayment < 0 || downPayment > finalTotal) {
                notify.warning('Entrada inválida', { description: 'Não pode ser negativa ou maior que o total.' });
                return;
            }
        }

        processingRef.current = true;
        setProcessing(true);

        try {
            // 1. Criar a venda
            const { data: saleData, error: saleError } = await supabase
                .from('vendas')
                .insert([{
                    cliente_id: selectedClient,
                    data_venda: nowLocalISO(),
                    valor_total: finalTotal,
                    forma_pagamento: paymentMethod,
                    desconto_percentual: discount > 0 ? discount : null,
                    desconto_valor: discount > 0 ? discountAmount : null
                }])
                .select()
                .single();

            if (saleError) throw saleError;

            // 2. Criar os itens da venda (SEM subtotal - é calculado automaticamente)
            const saleItems = cart.map(item => ({
                venda_id: saleData.id,
                produto_id: item.id,
                quantidade: item.quantity,
                valor_unitario: item.valor_venda
            }));

            const { error: itemsError } = await supabase
                .from('itens_venda')
                .insert(saleItems);

            if (itemsError) throw itemsError;

            // 3. SEMPRE criar parcelas para rastreabilidade no crediário
            const hojeISO = todayLocalISO();
            const agoraISO = nowLocalISO();
            let parcelasCriadas: ParcelaCriada[] = [];

            if (paymentMethod === 'FIADO') {
                // Venda parcelada - múltiplas parcelas não pagas
                type ParcelaInsert = {
                    venda_id: string;
                    numero_parcela: number;
                    valor_parcela: number;
                    data_vencimento: string;
                    data_pagamento?: string;
                    pago: boolean;
                    observacoes?: string;
                };
                const parcelas: ParcelaInsert[] = [];

                // Se houver entrada, criar parcela paga (número 0)
                const entrada = roundMoney(downPayment);
                if (entrada > 0) {
                    parcelas.push({
                        venda_id: saleData.id,
                        numero_parcela: 0,
                        valor_parcela: entrada,
                        data_vencimento: hojeISO,
                        data_pagamento: hojeISO,
                        pago: true,
                        observacoes: 'Entrada'
                    });
                }

                // Criar parcelas do saldo restante com split sem perda de centavos
                const saldoParcelar = roundMoney(finalTotal - entrada);
                const valores = splitInstallments(saldoParcelar, installments);

                const dataBase = new Date();
                for (let i = 1; i <= installments; i++) {
                    const dataVencimento = new Date(dataBase);
                    dataVencimento.setMonth(dataVencimento.getMonth() + i);
                    const yyyy = dataVencimento.getFullYear();
                    const mm = String(dataVencimento.getMonth() + 1).padStart(2, '0');
                    const dd = String(dataVencimento.getDate()).padStart(2, '0');

                    parcelas.push({
                        venda_id: saleData.id,
                        numero_parcela: i,
                        valor_parcela: valores[i - 1],
                        data_vencimento: `${yyyy}-${mm}-${dd}`,
                        pago: false
                    });
                }

                const { data: criadas, error: parcelasError } = await supabase
                    .from('parcelas_venda')
                    .insert(parcelas)
                    .select();
                parcelasCriadas = criadas || [];

                if (parcelasError) {
                    console.error('Erro ao criar parcelas:', parcelasError);
                    notify.warning('Venda criada, mas houve erro ao gerar parcelas', { description: 'Verifique o crediário.' });
                }
            } else {
                // Venda à vista - 1 parcela já paga para histórico e rastreabilidade
                const metodoPagamento = paymentMethod === 'CARTAO_CREDITO' ? 'Crédito' :
                    paymentMethod === 'CARTAO_DEBITO' ? 'Débito' :
                        paymentMethod === 'DINHEIRO' ? 'Dinheiro' :
                            paymentMethod;

                const { data: criadas, error: parcelasError } = await supabase
                    .from('parcelas_venda')
                    .insert([{
                        venda_id: saleData.id,
                        numero_parcela: 1,
                        valor_parcela: finalTotal,
                        data_vencimento: hojeISO,
                        data_pagamento: hojeISO,
                        pago: true,
                        observacoes: `Pagamento à vista - ${metodoPagamento}`
                    }])
                    .select();
                parcelasCriadas = criadas || [];

                if (parcelasError) {
                    console.error('Erro ao criar registro no crediário:', parcelasError);
                    notify.warning('Venda criada, mas houve erro ao registrar no crediário.');
                }

                // Ignora agoraISO (não usado) - mantém função importada para consistência
                void agoraISO;
            }

            // 4. Atualizar o estoque com guarda pessimista contra race condition:
            //    o update só acontece se o estoque atual for >= quantidade vendida.
            //    Se outro terminal já debitou, a linha não é afetada e avisamos.
            const stockFailures: string[] = [];
            for (const item of cart) {
                const { data: updated, error: stockError } = await supabase
                    .from('produtos')
                    .update({
                        quantidade_estoque: item.quantidade_estoque - item.quantity
                    })
                    .eq('id', item.id)
                    .gte('quantidade_estoque', item.quantity)
                    .select('id');

                if (stockError) throw stockError;
                if (!updated || updated.length === 0) {
                    stockFailures.push(item.descricao);
                }
            }

            if (stockFailures.length > 0) {
                notify.warning('Venda registrada com ressalvas', {
                    description: `Estoque não baixado de: ${stockFailures.join(', ')}. Verifique manualmente.`,
                    duration: 10000,
                });
            } else {
                notify.success('Venda finalizada com sucesso!');
            }

            // 5. Recibo automático. Falha aqui nunca desfaz a venda: só avisa.
            if (telefoneDigitado && cliente) {
                const { error: telError } = await supabase
                    .from('clientes')
                    .update({ telefone: formatPhone(telefoneDigitado) })
                    .eq('id', cliente.id);
                if (telError) console.error('Erro ao gravar telefone da cliente:', telError);
                else setClients(cs => cs.map(c => c.id === cliente.id ? { ...c, telefone: formatPhone(telefoneDigitado) } : c));
            }
            if (telefoneRecibo && cliente) {
                await enfileirarRecibo({
                    id: saleData.id,
                    cliente_id: cliente.id,
                    data_venda: saleData.data_venda,
                    valor_total: finalTotal,
                    forma_pagamento: paymentMethod,
                    cliente: { nome: cliente.nome },
                    parcelas: parcelasCriadas,
                    itens: cart.map(item => ({
                        id: item.id,
                        quantidade: item.quantity,
                        valor_unitario: item.valor_venda,
                        produto: { descricao: item.descricao, categoria: item.categoria, codigo: item.codigo },
                    })),
                    totalPago: roundMoney(parcelasCriadas.reduce((s, p) => s + Number(p.valor_pago ?? 0), 0)),
                    totalPendente: roundMoney(parcelasCriadas.reduce((s, p) => s + Number(p.saldo_devedor ?? 0), 0)),
                }, telefoneRecibo);
            }

            // Limpar carrinho e recarregar produtos
            setCart([]);
            setSelectedClient('');
            setTelefoneNovo('');
            setPaymentMethod('PIX');
            setInstallments(1);
            setDownPayment(0);
            setDiscount(0);
            fetchProducts();
        } catch (error: unknown) {
            console.error('Error finalizing sale:', error);
            notify.error('Erro ao finalizar venda', { description: mensagemDeErro(error) });
        } finally {
            processingRef.current = false;
            if (mountedRef.current) setProcessing(false);
        }
    };

    // Monta o recibo fora da tela, tira o PNG, guarda no bucket privado `recibos` e põe na
    // fila. O robô no PC da loja (scripts/whatsapp-rubia.mjs servico) envia do WhatsApp da Rubia.
    const enfileirarRecibo = async (venda: ReciboVenda, telefone: string) => {
        if (localStorage.getItem('demoMode') === 'true') return; // modo demonstração não envia nada
        try {
            setReciboAuto(venda);
            await esperarMontar();
            const imagem = await capturarRecibo(venda.id);
            const caminho = `${venda.id}.png`;
            const { error: upError } = await supabase.storage
                .from('recibos')
                .upload(caminho, imagem, { contentType: 'image/png', upsert: false });
            if (upError) throw upError;
            const { error: filaError } = await supabase.from('fila_recibos').insert([{
                venda_id: venda.id,
                telefone: `55${telefone}`,
                imagem: caminho,
                legenda: legendaRecibo(venda.cliente.nome, venda.valor_total, venda.totalPendente, window.location.origin),
            }]);
            if (filaError) throw filaError;
            notify.success('Recibo na fila do WhatsApp', { description: `Vai para ${formatPhone(telefone)} em até 1 minuto.` });
        } catch (error: unknown) {
            console.error('Erro ao pôr o recibo na fila:', error);
            notify.warning('A venda foi salva, mas o recibo não saiu sozinho', {
                description: 'Envie pelo Crediário, no botão do WhatsApp.',
                duration: 10000,
            });
        } finally {
            if (mountedRef.current) setReciboAuto(null);
        }
    };

    const clienteSelecionada = clients.find(c => c.id === selectedClient);
    const semWhatsapp = !!clienteSelecionada && !telefoneParaRecibo(clienteSelecionada.telefone || '');

    return (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {reciboAuto && <SaleReceipt sale={reciboAuto} />}
            {/* Coluna Principal - Produtos */}
            <div className="lg:col-span-2">
                <h2 className="text-3xl font-bold text-gray-800 mb-6">Vendas</h2>

                {/* Barra de Busca */}
                <div className="bg-white p-4 rounded-lg shadow-md mb-6">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="relative">
                            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
                            <input
                                type="text"
                                placeholder="Buscar produto..."
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                                className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-pink-500"
                            />
                        </div>
                        <div className="flex gap-2">
                            <div className="relative flex-1">
                                <QrCode className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-5 h-5" />
                                <input
                                    type="text"
                                    placeholder="Código QR..."
                                    value={qrCode}
                                    onChange={(e) => setQrCode(e.target.value)}
                                    onKeyPress={(e) => e.key === 'Enter' && searchByQRCode()}
                                    className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-pink-500"
                                />
                            </div>
                            <button
                                onClick={() => setShowScanner(true)}
                                className="bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700 transition-colors flex items-center gap-2"
                                title="Ler QR Code com câmera"
                            >
                                <Camera className="w-5 h-5" />
                                Ler QR
                            </button>
                            <button
                                onClick={searchByQRCode}
                                className="bg-pink-600 text-white px-4 py-2 rounded-md hover:bg-pink-700 transition-colors"
                            >
                                Buscar
                            </button>
                        </div>
                    </div>
                </div>

                {/* Grid de Produtos */}
                <div className="bg-white p-6 rounded-lg shadow-md">
                    {loading ? (
                        <p className="text-center text-gray-500">Carregando produtos...</p>
                    ) : filteredProducts.length === 0 ? (
                        <p className="text-center text-gray-500">Nenhum produto disponível.</p>
                    ) : (
                        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                            {filteredProducts.map((product) => (
                                <div
                                    key={product.id}
                                    onClick={() => addToCart(product)}
                                    className="border border-gray-200 rounded-lg p-3 cursor-pointer hover:shadow-lg hover:border-pink-500 transition-all"
                                >
                                    <div className="aspect-square mb-2 bg-gray-100 rounded-md overflow-hidden">
                                        {product.image_url ? (
                                            <img
                                                src={product.image_url}
                                                alt={product.descricao}
                                                className="w-full h-full object-cover"
                                            />
                                        ) : (
                                            <div className="w-full h-full flex items-center justify-center">
                                                <PackageIcon className="w-12 h-12 text-gray-400" />
                                            </div>
                                        )}
                                    </div>
                                    <div className="text-xs text-pink-600 font-semibold mb-1">
                                        {product.categoria}
                                    </div>
                                    <h3 className="text-sm font-medium text-gray-800 mb-2 line-clamp-2">
                                        {product.descricao}
                                    </h3>
                                    <div className="text-lg font-bold text-gray-900">
                                        {formatCurrency(product.valor_venda)}
                                    </div>
                                    <div className="text-xs text-gray-500 mt-1">
                                        Est: {product.quantidade_estoque}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            {/* Coluna Lateral - Carrinho e Checkout */}
            {/* Em mobile, pode ser um modal fixo se showMobileCart for true */}
            <div
                className={`lg:col-span-1 transition-all duration-300 ${showMobileCart
                    ? 'fixed inset-0 z-50 bg-white p-4 overflow-y-auto h-full'
                    : 'hidden lg:block'
                    }`}
                id="sales-summary"
            >
                <div className={`bg-white rounded-lg ${showMobileCart ? '' : 'shadow-md sticky top-6 p-6'}`}>
                    <div className="flex items-center justify-between mb-4">
                        <div className="flex items-center">
                            {showMobileCart && (
                                <button
                                    onClick={() => setShowMobileCart(false)}
                                    className="mr-3 p-2 hover:bg-gray-100 rounded-full lg:hidden"
                                >
                                    <ArrowDown className="w-5 h-5 transform rotate-90" />
                                </button>
                            )}
                            <h3 className="text-xl font-bold text-gray-800 flex items-center">
                                <ShoppingCart className="w-6 h-6 mr-2" />
                                Carrinho
                            </h3>
                        </div>
                        <div className="flex items-center gap-3">
                            <span className="bg-pink-600 text-white px-3 py-1 rounded-full text-sm font-bold">
                                {cart.reduce((total, item) => total + item.quantity, 0)}
                            </span>
                            {showMobileCart && (
                                <button
                                    onClick={() => setShowMobileCart(false)}
                                    className="text-gray-500 lg:hidden"
                                >
                                    <X className="w-6 h-6" />
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Itens do Carrinho */}
                    <div className="mb-6 max-h-64 overflow-y-auto">
                        {cart.length === 0 ? (
                            <p className="text-center text-gray-400 py-8">Carrinho vazio</p>
                        ) : (
                            cart.map((item) => (
                                <div key={item.id} className="flex items-center justify-between mb-3 pb-3 border-b border-gray-100">
                                    <div className="flex-1">
                                        <h4 className="text-sm font-medium text-gray-800">{item.descricao}</h4>
                                        <p className="text-xs text-gray-500">{formatCurrency(item.valor_venda)}</p>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="number"
                                            min="1"
                                            step="1"
                                            value={item.quantity}
                                            onChange={(e) => {
                                                const n = parseInt(e.target.value, 10);
                                                if (Number.isFinite(n)) updateQuantity(item.id, n);
                                            }}
                                            className="w-16 px-2 py-1 border border-gray-300 rounded text-center text-sm"
                                        />
                                        <button
                                            onClick={() => removeFromCart(item.id)}
                                            className="text-red-500 hover:text-red-700"
                                        >
                                            <Trash2 className="w-4 h-4" />
                                        </button>
                                    </div>
                                </div>
                            ))
                        )}
                    </div>

                    {/* Seleção de Cliente */}
                    <div className="mb-4">
                        <label className="block text-sm font-medium text-gray-700 mb-2">Cliente</label>
                        <select
                            value={selectedClient}
                            onChange={(e) => { setSelectedClient(e.target.value); setTelefoneNovo(''); }}
                            className="w-full px-4 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-pink-500"
                        >
                            <option value="">Selecione o cliente...</option>
                            {clients.map((client) => (
                                <option key={client.id} value={client.id}>
                                    {client.nome}
                                </option>
                            ))}
                        </select>
                        {semWhatsapp && (
                            <div className="mt-2 p-3 rounded-lg border border-amber-300 bg-amber-50">
                                <label className="block text-sm font-medium text-amber-900 mb-1">
                                    WhatsApp da cliente, para o recibo
                                </label>
                                <input
                                    type="tel"
                                    inputMode="tel"
                                    placeholder="(73) 99999-9999"
                                    value={telefoneNovo}
                                    onChange={(e) => setTelefoneNovo(e.target.value)}
                                    className="w-full px-3 py-2 border border-amber-300 rounded-md focus:outline-none focus:ring-2 focus:ring-pink-500"
                                />
                                <p className="text-xs mt-1 text-amber-800">
                                    Fica salvo no cadastro. Na próxima venda, o recibo vai sozinho.
                                </p>
                            </div>
                        )}
                        {selectedClient && (() => {
                            const tier: ClientTier = tierMap[selectedClient] || 'NOVO';
                            const info = TIER_INFO[tier];
                            return (
                                <div
                                    className={`mt-2 p-3 rounded-lg border-l-4 ${info.bgClass} ${info.borderClass}`}
                                    title="Informação interna — não aparece no recibo do cliente"
                                >
                                    <div className={`flex items-center gap-2 font-semibold ${info.textClass}`}>
                                        <span className="text-lg">{info.emoji}</span>
                                        <span>Classificação: {info.label}</span>
                                    </div>
                                    <p className={`text-xs mt-1 ${info.textClass} opacity-90`}>{info.description}</p>
                                    <p className="text-[10px] mt-1 text-gray-500 italic">
                                        🔒 Visível apenas para você — não sai no recibo.
                                    </p>
                                </div>
                            );
                        })()}
                    </div>

                    {/* Forma de Pagamento */}
                    <div className="mb-6">
                        <label className="block text-sm font-medium text-gray-700 mb-2">Pagamento</label>
                        <div className="grid grid-cols-2 gap-2">
                            {['PIX', 'CARTAO_CREDITO', 'CARTAO_DEBITO', 'DINHEIRO', 'FIADO'].map((method) => (
                                <button
                                    key={method}
                                    onClick={() => {
                                        setPaymentMethod(method);
                                        if (method !== 'FIADO') {
                                            setInstallments(1);
                                            setDownPayment(0);
                                        } else {
                                            setInstallments(2);
                                            setDiscount(0); // Resetar desconto ao selecionar Parcelado
                                        }
                                    }}
                                    className={`px-3 py-2 rounded-md text-sm font-medium transition-colors ${paymentMethod === method
                                        ? 'bg-pink-600 text-white'
                                        : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                                        }`}
                                >
                                    {method === 'CARTAO_CREDITO' ? 'Crédito' :
                                        method === 'CARTAO_DEBITO' ? 'Débito' :
                                            method === 'DINHEIRO' ? 'Dinheiro' :
                                                method === 'FIADO' ? 'Parcelado' : method}
                                </button>
                            ))}
                        </div>

                        {/* Desconto (apenas para à vista) */}
                        {(paymentMethod === 'PIX' || paymentMethod === 'CARTAO_DEBITO' || paymentMethod === 'DINHEIRO') && (
                            <div className="mt-4">
                                <label className="block text-sm font-medium text-gray-700 mb-2">Desconto (%)</label>
                                <div className="relative">
                                    <span className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-500">%</span>
                                    <input
                                        type="number"
                                        min="0"
                                        max="100"
                                        step="0.1"
                                        value={discount}
                                        onChange={(e) => {
                                            const value = parseFloat(e.target.value) || 0;
                                            if (value >= 0 && value <= 100) {
                                                setDiscount(value);
                                            }
                                        }}
                                        className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-pink-500"
                                        placeholder="0"
                                    />
                                </div>
                                {/* Botões Rápidos */}
                                <div className="grid grid-cols-3 gap-2 mt-2">
                                    {[5, 10, 15].map((percent) => (
                                        <button
                                            key={percent}
                                            type="button"
                                            onClick={() => setDiscount(percent)}
                                            className="px-2 py-1 text-xs bg-gray-100 hover:bg-gray-200 rounded-md transition-colors"
                                        >
                                            {percent}%
                                        </button>
                                    ))}
                                </div>
                                {/* Info do Desconto */}
                                {discount > 0 && (
                                    <div className="mt-2 text-xs space-y-1">
                                        <div className="flex justify-between text-gray-600">
                                            <span>Subtotal:</span>
                                            <span className="font-semibold">{formatCurrency(calculateTotal())}</span>
                                        </div>
                                        <div className="flex justify-between text-gray-600">
                                            <span>Desconto ({discount}%):</span>
                                            <span className="font-semibold text-green-600">- {formatCurrency((calculateTotal() * discount / 100))}</span>
                                        </div>
                                        <div className="flex justify-between text-gray-900 font-bold pt-1 border-t">
                                            <span>Total final:</span>
                                            <span className="text-pink-600">{formatCurrency(calculateFinalTotal())}</span>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Seleção de Parcelas e Entrada */}
                        {paymentMethod === 'FIADO' && (
                            <div className="mt-4 space-y-4">
                                {/* Campo de Entrada */}
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">Entrada (Opcional)</label>
                                    <div className="relative">
                                        <span className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-500">R$</span>
                                        <input
                                            type="number"
                                            min="0"
                                            max={calculateFinalTotal()}
                                            step="0.01"
                                            value={downPayment}
                                            onChange={(e) => {
                                                const value = parseFloat(e.target.value) || 0;
                                                if (value <= calculateFinalTotal()) {
                                                    setDownPayment(value);
                                                }
                                            }}
                                            className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-pink-500"
                                            placeholder="0.00"
                                        />
                                    </div>
                                    {/* Botões Rápidos */}
                                    <div className="grid grid-cols-4 gap-2 mt-2">
                                        {[10, 20, 30, 50].map((percent) => (
                                            <button
                                                key={percent}
                                                type="button"
                                                onClick={() => setDownPayment((calculateFinalTotal() * percent) / 100)}
                                                className="px-2 py-1 text-xs bg-gray-100 hover:bg-gray-200 rounded-md transition-colors"
                                            >
                                                {percent}%
                                            </button>
                                        ))}
                                    </div>
                                    {/* Info do Saldo */}
                                    {downPayment > 0 && (
                                        <div className="mt-2 text-xs space-y-1">
                                            <div className="flex justify-between text-gray-600">
                                                <span>Entrada:</span>
                                                <span className="font-semibold text-green-600">{formatCurrency(downPayment)}</span>
                                            </div>
                                            <div className="flex justify-between text-gray-600">
                                                <span>Saldo a parcelar:</span>
                                                <span className="font-semibold text-pink-600">{formatCurrency((calculateFinalTotal() - downPayment))}</span>
                                            </div>
                                        </div>
                                    )}
                                    {downPayment > calculateFinalTotal() && (
                                        <p className="text-xs text-red-600 mt-1">⚠️ Entrada não pode ser maior que o total</p>
                                    )}
                                </div>

                                {/* Seleção de Parcelas */}
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">Parcelas do Saldo</label>
                                    <select
                                        value={installments}
                                        onChange={(e) => setInstallments(parseInt(e.target.value))}
                                        className="w-full px-4 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-pink-500"
                                    >
                                        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((num) => {
                                            const saldoParcelar = calculateFinalTotal() - downPayment;
                                            const valorParcela = saldoParcelar / num;
                                            return (
                                                <option key={num} value={num}>
                                                    {num}x de {formatCurrency(valorParcela)}
                                                </option>
                                            );
                                        })}
                                    </select>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Total e Finalizar */}
                    <div className="border-t border-gray-200 pt-4">
                        <div className="flex justify-between items-center mb-4">
                            <span className="text-lg font-bold text-gray-800">Total:</span>
                            <span className="text-2xl font-bold text-pink-600">
                                {formatCurrency(calculateFinalTotal())}
                            </span>
                        </div>
                        <button
                            onClick={handleFinalizeSale}
                            disabled={cart.length === 0 || !selectedClient || processing}
                            className="w-full bg-pink-600 text-white font-bold py-3 rounded-md hover:bg-pink-700 transition-colors flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            <CreditCard className="w-5 h-5 mr-2" />
                            {processing ? 'Processando...' : 'Finalizar Venda'}
                        </button>
                    </div>
                </div>

                {/* QR Scanner Modal */}
                {showScanner && (
                    <div className="fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-50">
                        <div className="bg-white rounded-lg shadow-xl max-w-md w-full mx-4">
                            <div className="p-4 border-b border-gray-200 flex justify-between items-center">
                                <h3 className="text-xl font-bold text-gray-800 flex items-center">
                                    <Camera className="w-6 h-6 mr-2 text-blue-600" />
                                    Escanear QR Code
                                </h3>
                                <button
                                    onClick={() => setShowScanner(false)}
                                    className="text-gray-500 hover:text-gray-700"
                                >
                                    <X className="w-6 h-6" />
                                </button>
                            </div>
                            <div className="p-4">
                                <div className="aspect-square bg-black rounded-lg overflow-hidden">
                                    <Scanner
                                        onScan={handleScan}
                                        onError={handleScanError}
                                        constraints={{
                                            facingMode: 'environment'
                                        }}
                                        styles={{
                                            container: {
                                                width: '100%',
                                                height: '100%'
                                            }
                                        }}
                                    />
                                </div>
                                <p className="text-center text-sm text-gray-600 mt-4">
                                    Aponte a câmera para o QR Code do produto
                                </p>
                            </div>
                        </div>
                    </div>
                )}
            </div>

            {/* Floating Action Button para Mobile - Ir para Resumo */}
            {cart.length > 0 && !showMobileCart && (
                <div className="fixed bottom-6 right-4 left-4 z-50 lg:hidden animate-fade-in-up">
                    <button
                        onClick={() => setShowMobileCart(true)}
                        className="w-full bg-pink-600 text-white shadow-xl rounded-full py-4 px-6 flex items-center justify-between hover:bg-pink-700 transition-all transform hover:scale-[1.02] active:scale-95"
                    >
                        <div className="flex items-center gap-3">
                            <div className="bg-white text-pink-600 rounded-full w-8 h-8 flex items-center justify-center font-bold text-sm shadow-sm">
                                {cart.reduce((total, item) => total + item.quantity, 0)}
                            </div>
                            <span className="font-bold text-lg">Resumo</span>
                        </div>

                        <div className="flex items-center gap-2">
                            <span className="font-bold text-xl">
                                {formatCurrency(calculateFinalTotal())}
                            </span>
                            <ArrowDown className="w-6 h-6 animate-bounce" />
                        </div>
                    </button>
                    {/* Background de proteção para leitura */}
                    <div className="absolute inset-0 -z-10 bg-white/10 blur-md rounded-full"></div>
                </div>
            )}
        </div>
    );
};

export default Sales;
