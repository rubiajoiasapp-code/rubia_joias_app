/**
 * Robô do WhatsApp da Rubia: no lugar do CallMeBot (19/12/2026).
 *
 * Roda neste computador, conectado ao WhatsApp DELA como "aparelho conectado"
 * (igual ao WhatsApp Web). Sessão própria em %USERPROFILE%\.whatsapp-rubia,
 * separada do WhatsApp pessoal do Thony.
 *
 * Uso (na pasta do projeto):
 *   node scripts/whatsapp-rubia.mjs parear              abre o QR Code para ela escanear; não envia nada
 *   node scripts/whatsapp-rubia.mjs parear --codigo     em vez do QR, gera um código de 8 letras (ela longe do PC)
 *   node scripts/whatsapp-rubia.mjs status              diz se está conectado e com qual número
 *   node scripts/whatsapp-rubia.mjs lembrete            só MOSTRA o texto de hoje; não envia
 *   node scripts/whatsapp-rubia.mjs lembrete --confirmo envia o lembrete para ela mesma
 *        + --para 5573999530173                         envia para outro número (teste)
 *   node scripts/whatsapp-rubia.mjs servico             fica ligado: envia o recibo de cada venda para a
 *                                                       cliente (fila_recibos) e o lembrete dos dias úteis às 10:00
 *
 * Travas: sem --confirmo não envia; só envia se o número conectado for o dela; um
 * lembrete por dia para cada destino (envios.csv); no envio agendado, respeita o
 * "ativo" e o "fim de semana" da tela Configurações. Recibo: só vai o da venda com menos
 * de 12 horas (o mais velho vira VENCIDO e a Rubia manda pelo botão); cada venda sai uma vez
 * (venda_id UNIQUE no banco); recibo que ficou no meio do envio vira DUVIDA, nunca reenvia. Biblioteca: a mesma
 * whatsapp-web.js do Carapiplus (só lê de lá).
 */

import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { exec } from 'node:child_process';
import { conectar as conectarBanco } from './_cliente.mjs';
import { montarLembrete } from '../src/lib/lembrete.ts';

const BIBLIOTECA = 'C:\\Users\\CARAPITANGA\\Documents\\projects\\CARAPIPLUS\\whatsapp-servico\\node_modules\\';
const exigir = createRequire(BIBLIOTECA);
const { Client, LocalAuth, MessageMedia } = exigir('whatsapp-web.js');
const QRCode = exigir('qrcode');

const NUMERO_RUBIA = '5573999626212';
const LINK_APP = 'https://rubia-joias-app.vercel.app';
const PASTA = join(homedir(), '.whatsapp-rubia');
const ARQ_TRAVA = join(PASTA, 'em-uso.lock');
const ARQ_ENVIOS = join(PASTA, 'envios.csv');
const ARQ_QR = join(PASTA, 'qr.png');
const ARQ_PAGINA_QR = join(PASTA, 'qr.html');
const PRAZO_PAREAR_MS = 10 * 60 * 1000;
const PRAZO_CONEXAO_MS = 3 * 60 * 1000;

const args = process.argv.slice(2);
const comando = args[0];
const confirmado = args.includes('--confirmo');
const valorDe = (flag) => (args.indexOf(flag) >= 0 ? args[args.indexOf(flag) + 1] : undefined);
const mascarar = (n) => String(n).replace(/^(\d{4})(\d+)(\d{4})$/, (_, a, m, b) => `${a}${'*'.repeat(m.length)}${b}`);
const agora = () => new Date().toLocaleString('pt-BR');
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const hojeISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

mkdirSync(PASTA, { recursive: true });

// --- Trava: duas execuções ao mesmo tempo disputariam a mesma sessão ---
function pegarTrava() {
    if (existsSync(ARQ_TRAVA)) {
        const pid = Number(readFileSync(ARQ_TRAVA, 'utf8'));
        let vivo = false;
        try { process.kill(pid, 0); vivo = true; } catch { /* processo já acabou */ }
        if (vivo) { console.error(`Outro robô da Rubia já está rodando (processo ${pid}). Espere ele terminar.`); process.exit(1); }
    }
    writeFileSync(ARQ_TRAVA, String(process.pid));
}
function liberarTrava() { try { unlinkSync(ARQ_TRAVA); } catch { /* já saiu */ } }

function criarCliente() {
    return new Client({
        authStrategy: new LocalAuth({ dataPath: PASTA, clientId: 'rubia' }),
        puppeteer: { headless: true, timeout: 2 * 60 * 1000 },
    });
}

// Página que recarrega o QR sozinha: o WhatsApp troca o QR a cada ~20 s.
function gravarPaginaQr() {
    writeFileSync(ARQ_PAGINA_QR, `<!doctype html><meta charset="utf-8"><title>Conectar WhatsApp da Rubia</title>
<body style="font-family:sans-serif;text-align:center;padding:24px">
<h2>Conectar o WhatsApp da Rubia Joias</h2>
<p>No celular dela: WhatsApp &rarr; <b>⋮</b> (ou Configurações) &rarr; <b>Aparelhos conectados</b> &rarr; <b>Conectar um aparelho</b>.<br>Aponte a câmera para o quadrado abaixo.</p>
<img id="q" src="qr.png" width="360" style="border:12px solid #fff;box-shadow:0 0 0 1px #ccc">
<p style="color:#666">O código muda sozinho a cada 20 segundos. Pode escanear a qualquer momento.</p>
<script>setInterval(()=>{document.getElementById('q').src='qr.png?'+Date.now()},2000)</script>`);
}

function conectarWhatsApp(client, { podeParear, comCodigo, prazoMs }) {
    return new Promise((resolve, reject) => {
        let paginaAberta = false;
        let codigoPedido = false;
        let etapa = 'abrindo o navegador';
        let viuQr = false;
        // Sem QR e sem login depois de 30 s: anota a etapa e tira foto da tela, para saber onde travou
        // (12:08 de 19/12/2026: ficou 2 minutos sem QR e sem nenhum sinal).
        const vigia = setInterval(async () => {
            if (viuQr) return;
            const titulo = await client.pupPage?.title().catch(() => '?');
            await client.pupPage?.screenshot({ path: join(PASTA, 'tela.png') }).catch(() => {});
            console.log(`Ainda sem QR (${agora()}): ${etapa}; página "${titulo ?? 'não abriu'}". Foto: ${join(PASTA, 'tela.png')}`);
        }, 30000);
        const encerrar = () => { clearTimeout(prazo); clearInterval(vigia); };
        const prazo = setTimeout(() => { clearInterval(vigia); reject(new Error(`Não conectou em ${Math.round(prazoMs / 60000)} minuto(s). Última etapa: ${etapa}.`)); }, prazoMs);
        client.on('loading_screen', (pct) => { etapa = `carregando ${pct}%`; });
        client.on('change_state', (e) => { etapa = `estado ${e}`; });
        client.on('qr', async (qr) => {
            viuQr = true;
            if (!podeParear) { encerrar(); reject(new Error('NAO_PAREADO')); return; }
            if (comCodigo) {
                if (codigoPedido) return;
                codigoPedido = true;
                try { await client.requestPairingCode(NUMERO_RUBIA, true, 3 * 60 * 1000); }
                catch (e) { console.log(`Código de 8 letras indisponível (${e.message}). Rode "parear" sem --codigo para usar o QR.`); }
                return;
            }
            await QRCode.toFile(ARQ_QR, qr, { width: 400, margin: 2 }).catch(() => {});
            if (!paginaAberta) {
                paginaAberta = true;
                gravarPaginaQr();
                exec(`start "" "${ARQ_PAGINA_QR}"`);
                console.log(`QR Code aberto no navegador (${agora()}). Página: ${ARQ_PAGINA_QR}`);
            }
        });
        client.on('code', (c) => {
            const s = String(c);
            console.log(`CÓDIGO PARA A RUBIA: ${s.slice(0, 4)}-${s.slice(4)}   (${agora()}, vale ~3 minutos; renova sozinho)`);
        });
        client.on('authenticated', () => { viuQr = true; etapa = 'login aceito'; console.log('Login aceito. Carregando as conversas...'); });
        client.on('auth_failure', (m) => { encerrar(); reject(new Error(`Falha de login: ${m}`)); });
        client.on('ready', () => { encerrar(); resolve(); });
        client.initialize().catch((e) => { encerrar(); reject(e); });
    });
}

async function fechar(client) {
    const ok = await Promise.race([client.destroy().then(() => true, () => true), esperar(30000).then(() => false)]);
    if (!ok) { try { client.pupBrowser.process().kill(); } catch { /* já fechou */ } }
}

const numeroConectado = (client) => client.info?.wid?.user ?? '';
// No WhatsApp, número de celular antigo do Brasil vem SEM o 9 da frente: 557399626212 é o
// mesmo que 5573999626212. Na 1ª conexão (19/12/2026) a trava não sabia disso e desconectou a Rubia.
const semNove = (n) => String(n).replace(/^(55\d{2})9(\d{8})$/, '$1$2');
const ehDaRubia = (n) => semNove(n) === semNove(NUMERO_RUBIA);

// --- Lembrete ---
async function lerParcelasAbertas(hoje) {
    const db = conectarBanco();
    const { data: cfg, error: e1 } = await db.from('configuracoes_notificacoes').select('ativo,enviar_finais_semana').limit(1).maybeSingle();
    if (e1) throw new Error(`Falha ao ler Configurações: ${e1.message}`);
    const parcelas = [];
    let esperado = null;
    for (let de = 0; ; de += 1000) {
        const { data, error, count } = await db
            .from('parcelas_venda')
            .select('numero_parcela,saldo_devedor,data_vencimento,venda:vendas(cliente:clientes(nome))', { count: 'exact' })
            .eq('pago', false)
            .lte('data_vencimento', hoje)
            .order('id')
            .range(de, de + 999);
        if (error) throw new Error(`Falha ao ler parcelas: ${error.message}`);
        if (esperado === null) esperado = count;
        for (const p of data) {
            parcelas.push({
                cliente: p.venda?.cliente?.nome?.trim() || 'Cliente sem nome',
                numero: p.numero_parcela,
                saldo: Number(p.saldo_devedor),
                vencimento: p.data_vencimento,
            });
        }
        if (data.length < 1000) break;
    }
    // Leitura incompleta não vira lembrete: um total errado é pior que nenhum.
    if (esperado !== null && parcelas.length !== esperado) {
        throw new Error(`Leitura incompleta: o banco informou ${esperado} parcelas, chegaram ${parcelas.length}.`);
    }
    return { cfg, parcelas };
}

function jaEnviouHoje(destino, hoje) {
    if (!existsSync(ARQ_ENVIOS)) return false;
    return readFileSync(ARQ_ENVIOS, 'utf8').split('\n').some((l) => {
        const [dia, para, situacao] = l.split(';');
        return dia === hoje && para === destino && (situacao === 'ENVIADO' || situacao === 'DUVIDA');
    });
}
function registrar(hoje, destino, situacao, detalhe) {
    if (!existsSync(ARQ_ENVIOS)) writeFileSync(ARQ_ENVIOS, '\ufeffdia;para;situacao;quando;detalhe\n', 'utf8');
    appendFileSync(ARQ_ENVIOS, `${hoje};${destino};${situacao};${agora()};${String(detalhe).replace(/[;\r\n]/g, ' ')}\n`, 'utf8');
}

// externo: conexão já aberta pelo `servico` (que já tem a trava). Sem ele, abre e fecha a própria.
async function lembrete(externo) {
    const hoje = hojeISO();
    const destino = (valorDe('--para') || NUMERO_RUBIA).replace(/\D/g, '');
    const agendado = !valorDe('--para');
    const { cfg, parcelas } = await lerParcelasAbertas(hoje);

    if (agendado && cfg && cfg.ativo === false) { console.log('Lembrete desligado na tela Configurações. Nada enviado.'); return; }
    const dia = new Date().getDay();
    if (agendado && (dia === 0 || dia === 6) && cfg && !cfg.enviar_finais_semana) {
        console.log('Hoje é fim de semana e o envio no fim de semana está desligado em Configurações. Nada enviado.');
        return;
    }

    const texto = montarLembrete(parcelas, hoje, LINK_APP);
    if (!texto) { console.log('Nada vence hoje e ninguém está em atraso. Nada enviado.'); return; }

    console.log(`--- Lembrete de hoje (para ${mascarar(destino)}) ---\n${texto}\n---`);
    if (!confirmado && !externo) { console.log('Só mostrei o texto. Para enviar, repita com --confirmo.'); return; }
    // --conferir: entra mesmo com registro de hoje, só para olhar a conversa (nunca envia se o lembrete já estiver lá).
    if (jaEnviouHoje(destino, hoje) && !args.includes('--conferir') && !args.includes('--refazer')) { console.log(`Já saiu um lembrete hoje para ${mascarar(destino)} (envios.csv). Não envio de novo.`); return; }

    if (!externo) pegarTrava();
    const client = externo ?? criarCliente();
    try {
        if (!externo) await conectarWhatsApp(client, { podeParear: false, prazoMs: PRAZO_CONEXAO_MS });
        const conectado = numeroConectado(client);
        if (!ehDaRubia(conectado)) throw new Error(`O WhatsApp conectado é ${mascarar(conectado)}, não o da Rubia. Nada enviado.`);

        const wid = await client.getNumberId(destino);
        if (!wid) throw new Error(`O número ${mascarar(destino)} não tem WhatsApp. Nada enviado.`);

        // O lembrete de hoje já está na conversa? Então já saiu: não envia de novo. Compara só a 1ª linha
        // ("lembrete de 19/12"): o total em atraso muda ao longo do dia, e o texto inteiro deixaria de bater.
        // (12:13 de 19/12/2026: o sendMessage da 1.34.7 enviou e devolveu undefined; sem esta conferência,
        // repetir o comando mandaria duas vezes.)
        const inicioDoDia = Math.floor(new Date(new Date().setHours(0, 0, 0, 0)).getTime() / 1000);
        const procurar = (desde) => client.pupPage.evaluate((chat, corpo, t0) => {
            const m = window.require('WAWebCollections').Msg.getModelsArray()
                .filter((x) => x.id?.fromMe && x.id.remote?._serialized === chat && (x.t || 0) >= t0 && String(x.body || '').split('\n')[0] === corpo);
            return m.length ? Math.max(...m.map((x) => x.ack ?? 0)) : null;
        }, wid._serialized, texto.split('\n')[0], desde);
        const chat = await client.getChatById(wid._serialized).catch(() => null);
        if (chat) await chat.fetchMessages({ limit: 30 }).catch(() => {});
        // --refazer: a mensagem de hoje que ficou no reloginho (nunca saiu) é apagada só neste aparelho,
        // e o lembrete vai de novo. Mensagem com tique (já saiu) nunca é apagada.
        if (args.includes('--refazer')) {
            const presas = await client.pupPage.evaluate((c, corpo, t0) => window.require('WAWebCollections').Msg.getModelsArray()
                .filter((x) => x.id?.fromMe && x.id.remote?._serialized === c && (x.t || 0) >= t0 && (x.ack ?? 0) < 1 && String(x.body || '').split('\n')[0] === corpo)
                .map((x) => x.id._serialized || x.id.toString()), wid._serialized, texto.split('\n')[0], inicioDoDia);
            console.log(`Mensagens presas no reloginho hoje: ${presas.length}.`);
            const recentes = chat ? await chat.fetchMessages({ limit: 30, fromMe: true }).catch(() => []) : [];
            for (const id of presas) {
                const m = recentes.find((x) => x.id?._serialized === id) ?? await client.getMessageById(id).catch(() => null);
                if (!m) { console.log(`Não achei a mensagem ${id.slice(-8)} para apagar.`); continue; }
                const apagou = await m.delete(false).then(() => true, (e) => { console.log(`O WhatsApp não deixou apagar (${e.message}). Envio de novo assim mesmo.`); return false; });
                if (apagou) console.log(`Apaguei (só neste aparelho) a mensagem presa no reloginho: ${id.slice(-8)}`);
            }
            await esperar(3000);
        }
        let jaNaConversa = await procurar(inicioDoDia).catch(() => null);
        // --refazer: a que ficou no reloginho não conta como enviada; só a que tem tique impede o reenvio.
        if (args.includes('--refazer') && jaNaConversa !== null && jaNaConversa < 1) jaNaConversa = null;
        // Parado no reloginho: fica conectado até 2 min, para o WhatsApp Web terminar de enviar.
        for (let i = 0; i < 24 && jaNaConversa !== null && jaNaConversa < 1; i++) {
            if (i === 0) console.log('O lembrete está na conversa, parado no reloginho. Espero até 2 minutos para ele sair...');
            await esperar(5000);
            jaNaConversa = (await procurar(inicioDoDia).catch(() => null)) ?? jaNaConversa;
        }
        if (jaNaConversa !== null) {
            registrar(hoje, destino, jaNaConversa >= 1 ? 'ENVIADO' : 'DUVIDA', `já estava na conversa (tique ${jaNaConversa})`);
            console.log(`Este lembrete já está na conversa com ${mascarar(destino)} (tique ${jaNaConversa}). Não envio de novo.`);
            return;
        }

        const desde = Math.floor(Date.now() / 1000) - 5;
        // Mesmas opções do whatsapp_pessoal.js, que envia certo: sem elas a 1.34.7 falha no "visto" e trava na prévia do link.
        await client.sendMessage(wid._serialized, texto, { sendSeen: false, linkPreview: false, waitUntilMsgSent: true }).catch((e) => console.log(`Aviso do envio: ${e.message}`));
        // Confirma pela conversa: espera o tique do servidor (ack >= 1) até 2 min. Fechar o navegador antes
        // disso deixa a mensagem presa no reloginho (12:13 de 19/12/2026).
        let ack = -1;
        for (let i = 0; i < 60 && ack < 1; i++) {
            await esperar(2000);
            ack = (await procurar(desde).catch(() => null)) ?? -1;
        }
        const situacao = ack >= 1 ? 'ENVIADO' : 'DUVIDA';
        registrar(hoje, destino, ack < 0 ? 'DUVIDA' : situacao, `tique ${ack}`);
        console.log(situacao === 'ENVIADO'
            ? `ENVIADO para ${mascarar(destino)} às ${agora()} (tique ${ack}).`
            : `DÚVIDA: a mensagem saiu do robô, mas o WhatsApp não confirmou em 2 minutos. Confira o celular antes de repetir.`);
    } finally {
        if (!externo) {
            await fechar(client);
            liberarTrava();
        }
    }
}

// --- Recibo automático (fila_recibos) ---
const PRAZO_RECIBO_H = 12;          // decisão dele (1B): recibo de venda mais velha não sai sozinho
const INTERVALO_FILA_MS = 20 * 1000;
const HORA_LEMBRETE = 10;           // dias úteis; o lembrete() confere o "fim de semana" e o "ativo"

async function marcar(db, id, situacao, detalhe) {
    const { error } = await db.from('fila_recibos')
        .update({ situacao, detalhe, ...(situacao === 'ENVIADO' ? { enviado_em: new Date().toISOString() } : {}) })
        .eq('id', id);
    if (error) console.log(`${agora()} · não consegui marcar ${situacao} no recibo ${id.slice(0, 8)}: ${error.message}`);
}

async function enviarRecibo(client, db, r) {
    const { data: arquivo, error: eArq } = await db.storage.from('recibos').download(r.imagem);
    if (eArq || !arquivo) return marcar(db, r.id, 'FALHOU', `imagem não baixou: ${eArq?.message ?? 'vazia'}`);
    const wid = await client.getNumberId(r.telefone);
    if (!wid) return marcar(db, r.id, 'FALHOU', 'este número não tem WhatsApp');

    const midia = new MessageMedia('image/png', Buffer.from(await arquivo.arrayBuffer()).toString('base64'), 'recibo.png');
    const desde = Math.floor(Date.now() / 1000) - 5;
    await client.sendMessage(wid._serialized, midia, { caption: r.legenda, sendSeen: false, linkPreview: false, waitUntilMsgSent: true })
        .catch((e) => console.log(`${agora()} · aviso do envio: ${e.message}`));
    // Confirma pela conversa, igual ao lembrete: tique do servidor (ack >= 1) em até 2 minutos.
    let ack = -1;
    for (let i = 0; i < 60 && ack < 1; i++) {
        await esperar(2000);
        ack = await client.pupPage.evaluate((c, t0) => {
            const m = window.require('WAWebCollections').Msg.getModelsArray()
                .filter((x) => x.id?.fromMe && x.id.remote?._serialized === c && (x.t || 0) >= t0 && x.type === 'image');
            return m.length ? Math.max(...m.map((x) => x.ack ?? 0)) : -1;
        }, wid._serialized, desde).catch(() => -1);
    }
    await marcar(db, r.id, ack >= 1 ? 'ENVIADO' : 'DUVIDA', `tique ${ack}`);
    console.log(`${agora()} · recibo ${ack >= 1 ? 'ENVIADO' : 'em DÚVIDA'} para ${mascarar(r.telefone)} (tique ${ack}).`);
}

async function processarFila(client, db) {
    const limite = new Date(Date.now() - PRAZO_RECIBO_H * 3600 * 1000).toISOString();
    const { data: vencidos } = await db.from('fila_recibos')
        .update({ situacao: 'VENCIDO', detalhe: `mais de ${PRAZO_RECIBO_H} horas na fila` })
        .eq('situacao', 'PENDENTE').lt('criado_em', limite).select('id');
    if (vencidos?.length) console.log(`${agora()} · ${vencidos.length} recibo(s) VENCIDO(s): a Rubia envia pelo Crediário.`);

    const { data: fila, error } = await db.from('fila_recibos')
        .select('id, telefone, imagem, legenda').eq('situacao', 'PENDENTE').order('criado_em').limit(5);
    if (error) throw new Error(`Falha ao ler a fila: ${error.message}`);
    for (const r of fila) {
        // Pega o recibo só se ainda estiver PENDENTE: nunca dois envios do mesmo.
        const { data: meu } = await db.from('fila_recibos').update({ situacao: 'ENVIANDO' })
            .eq('id', r.id).eq('situacao', 'PENDENTE').select('id');
        if (!meu?.length) continue;
        try { await enviarRecibo(client, db, r); }
        catch (e) { await marcar(db, r.id, 'DUVIDA', `erro no envio: ${e.message}`); console.log(`${agora()} · erro no recibo: ${e.message}`); }
    }
}

// Fica ligado. Se o WhatsApp cair, sai com erro e a tarefa do Windows reinicia o robô.
async function servico() {
    pegarTrava();
    const db = conectarBanco();
    // Recibo que ficou no meio do envio (robô caiu): pode ter saído. Vira DÚVIDA, nunca reenvia sozinho.
    const { data: presos } = await db.from('fila_recibos')
        .update({ situacao: 'DUVIDA', detalhe: 'o robô parou no meio do envio' }).eq('situacao', 'ENVIANDO').select('id');
    if (presos?.length) console.log(`${agora()} · ${presos.length} recibo(s) ficaram no meio do envio: marcados como DÚVIDA.`);

    const client = criarCliente();
    let caiu = null;
    try {
        await conectarWhatsApp(client, { podeParear: false, prazoMs: PRAZO_CONEXAO_MS });
        if (!ehDaRubia(numeroConectado(client))) throw new Error(`O WhatsApp conectado é ${mascarar(numeroConectado(client))}, não o da Rubia.`);
        client.on('disconnected', (motivo) => { caiu = motivo || 'desconectado'; });
        console.log(`${agora()} · robô da Rubia ligado. Olho a fila de recibos a cada ${INTERVALO_FILA_MS / 1000} s.`);
        let lembreteDe = '';
        while (!caiu) {
            try { await processarFila(client, db); } catch (e) { console.log(`${agora()} · ${e.message}`); }
            const h = new Date().getHours();
            if (h >= HORA_LEMBRETE && h < 20 && lembreteDe !== hojeISO()) {
                lembreteDe = hojeISO();
                try { await lembrete(client); } catch (e) { console.log(`${agora()} · lembrete: ${e.message}`); }
            }
            await esperar(INTERVALO_FILA_MS);
        }
        throw new Error(`O WhatsApp desconectou (${caiu}).`);
    } finally {
        await fechar(client);
        liberarTrava();
    }
}

async function parear() {
    pegarTrava();
    const client = criarCliente();
    try {
        console.log(`Abrindo o WhatsApp Web (${agora()})... prazo de 10 minutos para ela conectar.`);
        await conectarWhatsApp(client, { podeParear: true, comCodigo: args.includes('--codigo'), prazoMs: PRAZO_PAREAR_MS });
        const conectado = numeroConectado(client);
        if (!ehDaRubia(conectado)) {
            // Celular errado escaneou: desconecta na hora, para o robô nunca enviar de outro número.
            await client.logout().catch(() => {});
            throw new Error(`Conectou o número ${mascarar(conectado)}, que não é o da Rubia. Desconectei. Escaneie com o celular DELA.`);
        }
        console.log(`CONECTADO: WhatsApp da Rubia (${mascarar(conectado)}) às ${agora()}.`);
    } finally {
        // QR vencido não fica na página: escanear um código velho só dá erro no celular dela.
        try { unlinkSync(ARQ_QR); } catch { /* sem QR */ }
        await fechar(client);
        liberarTrava();
    }
}

async function status() {
    pegarTrava();
    const client = criarCliente();
    try {
        await conectarWhatsApp(client, { podeParear: false, prazoMs: PRAZO_CONEXAO_MS });
        console.log(`Conectado: ${mascarar(numeroConectado(client))} (${ehDaRubia(numeroConectado(client)) ? 'é o da Rubia' : 'NÃO é o da Rubia'}).`);
    } catch (e) {
        console.log(e.message === 'NAO_PAREADO' ? 'Não conectado. Rode: node scripts/whatsapp-rubia.mjs parear' : `Erro: ${e.message}`);
        process.exitCode = 1;
    } finally {
        await fechar(client);
        liberarTrava();
    }
}

// Só LÊ: mostra as mensagens que o robô deixou hoje na conversa com <número> e o tique de cada uma.
// Fica conectado até 3 min, porque o WhatsApp Web só termina de enviar o que está no reloginho enquanto está aberto.
async function mensagens() {
    const destino = (valorDe('--para') || '').replace(/\D/g, '');
    if (!destino) { console.log('Use: mensagens --para <número>'); process.exitCode = 1; return; }
    pegarTrava();
    const client = criarCliente();
    try {
        await conectarWhatsApp(client, { podeParear: false, prazoMs: PRAZO_CONEXAO_MS });
        const wid = await client.getNumberId(destino);
        if (!wid) throw new Error(`O número ${mascarar(destino)} não tem WhatsApp.`);
        const chat = await client.getChatById(wid._serialized).catch(() => null);
        if (chat) await chat.fetchMessages({ limit: 30 }).catch(() => {});
        const t0 = Math.floor(new Date(new Date().setHours(0, 0, 0, 0)).getTime() / 1000);
        const ler = () => client.pupPage.evaluate((c, t) => window.require('WAWebCollections').Msg.getModelsArray()
            .filter((x) => x.id?.fromMe && x.id.remote?._serialized === c && (x.t || 0) >= t)
            .map((x) => ({ hora: new Date(x.t * 1000).toLocaleTimeString('pt-BR'), ack: x.ack ?? 0, linha: String(x.body || '').split('\n')[0].slice(0, 60) })), wid._serialized, t0);
        let lista = await ler();
        for (let i = 0; i < 36 && lista.some((m) => m.ack < 1); i++) {
            if (i === 0) console.log('Há mensagem no reloginho. Fico conectado até 3 minutos para ela sair...');
            await esperar(5000);
            lista = await ler();
        }
        const nome = { 0: 'reloginho (não saiu)', 1: '1 tique (saiu)', 2: '2 tiques (chegou)', 3: 'azul (lida)', 4: 'tocada' };
        if (!lista.length) console.log(`Nenhuma mensagem de hoje na conversa com ${mascarar(destino)}.`);
        for (const m of lista) console.log(`${m.hora} · ${nome[m.ack] ?? `tique ${m.ack}`} · ${m.linha}`);
    } finally {
        await fechar(client);
        liberarTrava();
    }
}

const comandos = { parear, status, lembrete, mensagens, servico };
if (!comandos[comando]) {
    console.log('Comandos: parear [--codigo] | status | lembrete [--confirmo] [--para <número>] | mensagens --para <número> | servico');
    process.exit(1);
}
try {
    await comandos[comando]();
} catch (e) {
    console.error(e.message === 'NAO_PAREADO' ? 'O WhatsApp da Rubia não está conectado. Rode: node scripts/whatsapp-rubia.mjs parear' : `Erro: ${e.message}`);
    liberarTrava();
    process.exit(1);
}
process.exit(process.exitCode ?? 0);
