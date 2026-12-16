
import makeWASocket, {
    DisconnectReason,
    useMultiFileAuthState,
    generateWAMessageFromContent,
    jidNormalizedUser,
    proto
} from '@whiskeysockets/baileys'

import qrcode from 'qrcode-terminal'
import express from 'express'
import { timingSafeEqual } from 'node:crypto'

// ═══════════ CONFIGURACIÓN ═══════════

const NUMERO_PERMITIDO = process.env.NUMERO_PERMITIDO || ''

const LID_PERMITIDO = process.env.LID_PERMITIDO || ''

const USUARIOS_PERMITIDOS = new Set([
    `${NUMERO_PERMITIDO}@s.whatsapp.net`,
    `${LID_PERMITIDO}@lid`
])

const ZONA_HORARIA = 'America/Santiago'

const mensajesProcesados = new Set()

let reconexionPendiente = null
let socketActivo = null
const API_TOKEN = process.env.BOT_API_TOKEN || ''
const N8N_WEBHOOK_URL = process.env.N8N_WEBHOOK_URL || ''
const N8N_TOKEN = process.env.N8N_WEBHOOK_TOKEN || ''
if (!/^\d{8,15}$/.test(NUMERO_PERMITIDO) || !/^\d+$/.test(LID_PERMITIDO) || API_TOKEN.length < 32) {
    throw new Error('Configura NUMERO_PERMITIDO, LID_PERMITIDO y BOT_API_TOKEN (mínimo 32 caracteres)')
}
const app = express()
app.use(express.json({ limit: '32kb' }))
app.use((req, res, next) => {
    const supplied = Buffer.from(req.get('authorization') || '')
    const expected = Buffer.from(`Bearer ${API_TOKEN}`)
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        return res.status(401).json({ error: 'No autorizado' })
    }
    next()
})
app.get('/health', (req, res) => res.json({ connected: Boolean(socketActivo) }))
app.post('/send', async (req, res) => {
    const text = req.body?.text
    if (typeof text !== 'string' || !text.trim() || text.length > 4000) return res.status(400).json({ error: 'Texto inválido' })
    if (!socketActivo) return res.status(503).json({ error: 'WhatsApp desconectado' })
    try {
        const sent = await socketActivo.sendMessage(`${NUMERO_PERMITIDO}@s.whatsapp.net`, { text })
        registrarMensaje(sent?.key?.id)
        res.json({ ok: true, id: sent?.key?.id })
    } catch { res.status(502).json({ error: 'No se pudo enviar' }) }
})
app.listen(3000, '0.0.0.0', () => console.log('API interna en puerto 3000'))

// ═══════════ VALIDAR USUARIO ═══════════

function usuarioAutorizado(message) {

    const jid = message.key.remoteJid

    if (!jid) return false

    // Bloquear grupos, estados y canales
    if (
        !jid.endsWith('@s.whatsapp.net') &&
        !jid.endsWith('@lid')
    ) {
        return false
    }

    const identificadores = [
        jid,
        message.key.remoteJidAlt
    ].filter(Boolean)

    return identificadores.some(id =>
        USUARIOS_PERMITIDOS.has(
            jidNormalizedUser(id)
        )
    )
}


// ═══════════ PARSEAR EVENTO ═══════════

function parseEventRequest(text) {
    const pattern = /^Hola, quiero consultar por un evento\.\s*\r?\nTu nombre:[ \t]*([^\r\n]+)\r?\nTu número de teléfono:[ \t]*([^\r\n]+)\r?\nTipo de evento:[ \t]*([^\r\n]+)\r?\nDescribe tu evento:[ \t]*([\s\S]+)$/i;

    const match = text.trim().match(pattern);

    if (!match) return null;

    return {
        command: 'evento',
        nombre: match[1].trim(),
        numero: match[2].trim(),
        tipo_evento: match[3].trim(),
        descripcion: match[4].trim()
    };
}

async function enviarSolicitudEvento(evento) {
    if (!N8N_WEBHOOK_URL || !N8N_TOKEN) {
        throw new Error('n8n no está configurado')
    }

    const webhook = new URL(N8N_WEBHOOK_URL)
    if (!['http:', 'https:'].includes(webhook.protocol)) {
        throw new Error('URL del webhook inválida')
    }

    const response = await fetch(webhook, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${N8N_TOKEN}`
        },
        body: JSON.stringify(evento),
        signal: AbortSignal.timeout(15000)
    })

    if (!response.ok) {
        throw new Error(`n8n rechazó la solicitud (HTTP ${response.status})`)
    }
}

function obtenerTexto(message) {
    let contenido = message.message
    while (
        contenido?.viewOnceMessage?.message ||
        contenido?.viewOnceMessageV2?.message ||
        contenido?.viewOnceMessageV2Extension?.message ||
        contenido?.ephemeralMessage?.message
    ) {
        contenido = contenido.viewOnceMessage?.message ||
            contenido.viewOnceMessageV2?.message ||
            contenido.viewOnceMessageV2Extension?.message ||
            contenido.ephemeralMessage?.message
    }
    return contenido?.conversation || contenido?.extendedTextMessage?.text || null
}


// ═══════════ MENÚ INTERACTIVO ═══════════

async function enviarMenu(sock, jid) {

    const mensaje = generateWAMessageFromContent(
        jid,
        {
            interactiveMessage:
                proto.Message.InteractiveMessage.create({

                    header: {
                        title: '🤖 Menú de Mi Bot',
                        hasMediaAttachment: false
                    },

                    body: {
                        text: '¡Bienvenido! Selecciona una de las siguientes opciones.'
                    },

                    footer: {
                        text: 'Asistente automático privado'
                    },

                    nativeFlowMessage: {
                        buttons: [
                            {
                                name: 'quick_reply',
                                buttonParamsJson: JSON.stringify({
                                    display_text: '📅 Consultar disponibilidad',
                                    id: 'evento_disponibilidad'
                                })
                            },
                            {
                                name: 'quick_reply',
                                buttonParamsJson: JSON.stringify({
                                    display_text: '💰 Solicitar cotización',
                                    id: 'evento_cotizacion'
                                })
                            },
                            {
                                name: 'quick_reply',
                                buttonParamsJson: JSON.stringify({
                                    display_text: '👤 Hablar con un ejecutivo',
                                    id: 'evento_ejecutivo'
                                })
                            }
                        ]
                    }
                })
        },
        {
            userJid: sock.user.id
        }
    )

    // Evitar procesar mensajes enviados por el bot
    if (mensaje.key.id) {
        registrarMensaje(mensaje.key.id)
    }

    await sock.relayMessage(jid, mensaje.message, {
        messageId: mensaje.key.id,

        additionalNodes: [
            {
                tag: 'biz',
                attrs: {},
                content: [
                    {
                        tag: 'interactive',
                        attrs: {
                            type: 'native_flow',
                            v: '1'
                        },
                        content: [
                            {
                                tag: 'native_flow',
                                attrs: {
                                    v: '9',
                                    name: 'mixed'
                                }
                            }
                        ]
                    }
                ]
            }
        ]
    })
}

// ═══════════ CONTROL DE DUPLICADOS ═══════════

function registrarMensaje(id) {

    if (!id) return

    mensajesProcesados.add(id)

    const temporizador = setTimeout(() => {
        mensajesProcesados.delete(id)
    }, 120_000)

    temporizador.unref()
}

// ═══════════ LEER MENSAJES Y BOTONES ═══════════

function getButtonId(message) {
    const paramsJson = message?.message?.interactiveResponseMessage
        ?.nativeFlowResponseMessage?.paramsJson

    if (typeof paramsJson !== 'string') return null

    try {
        const params = JSON.parse(paramsJson)
        return typeof params?.id === 'string' ? params.id : null
    } catch {
        return null
    }
}

function obtenerComando(message) {

    let contenido = message.message

    if (!contenido) return null

    while (
        contenido?.viewOnceMessage?.message ||
        contenido?.viewOnceMessageV2?.message ||
        contenido?.viewOnceMessageV2Extension?.message ||
        contenido?.ephemeralMessage?.message
    ) {
        contenido =
            contenido.viewOnceMessage?.message ||
            contenido.viewOnceMessageV2?.message ||
            contenido.viewOnceMessageV2Extension?.message ||
            contenido.ephemeralMessage?.message
    }

    let texto =
        contenido?.conversation ||
        contenido?.extendedTextMessage?.text ||
        contenido?.buttonsResponseMessage?.selectedButtonId ||
        contenido?.templateButtonReplyMessage?.selectedId ||
        contenido?.listResponseMessage?.singleSelectReply
            ?.selectedRowId

    texto = getButtonId(message) ?? texto

    return typeof texto === 'string'
        ? texto.trim().toLowerCase()
        : null
}

// ═══════════ CONEXIÓN CON WHATSAPP ═══════════

async function connectToWhatsApp() {

    const { state, saveCreds } =
        await useMultiFileAuthState('auth_info_baileys')

    const sock = makeWASocket({
        auth: state,
        markOnlineOnConnect: false,
        syncFullHistory: false
    })

    // ═══════════ ESTADO DE CONEXIÓN ═══════════

    sock.ev.on('connection.update', (update) => {

        const { connection, lastDisconnect, qr } = update

        if (qr) {

            console.log('📱 Escanea el código QR:')

            qrcode.generate(qr, {
                small: true
            })
        }

        if (connection === 'close') {
            if (socketActivo === sock) socketActivo = null

            const statusCode =
                lastDisconnect?.error?.output?.statusCode

            const shouldReconnect =
                statusCode !== DisconnectReason.loggedOut &&
                statusCode !== DisconnectReason.connectionReplaced

            console.log(
                '⚠️ Conexión cerrada. Reconectar:',
                shouldReconnect
            )

            if (shouldReconnect && !reconexionPendiente) {

                reconexionPendiente = setTimeout(() => {

                    reconexionPendiente = null

                    connectToWhatsApp().catch(console.error)

                }, 3000)

            } else if (!shouldReconnect) {

                console.log(
                    '❌ Sesión cerrada o reemplazada.'
                )
            }
        }

        if (connection === 'open') {
            socketActivo = sock

            if (reconexionPendiente) {
                clearTimeout(reconexionPendiente)
                reconexionPendiente = null
            }

            console.log('══════════════════════════════')
            console.log('✅ Bot conectado a WhatsApp')
            console.log('✅ Botonera interactiva habilitada')
            console.log('🔒 Modo privado activado')
            
            
            console.log('🚫 Grupos bloqueados')
            console.log('🚫 Otros usuarios bloqueados')
            console.log('🟢 Esperando comandos...')
            console.log('══════════════════════════════')
        }
    })

    // ═══════════ GUARDAR SESIÓN ═══════════

    sock.ev.on('creds.update', saveCreds)

    // ═══════════ RECEPCIÓN DE MENSAJES ═══════════

    sock.ev.on('messages.upsert', async (event) => {

        if (event.type !== 'notify') return

        for (const message of event.messages) {

            const jid = message.key.remoteJid
            const id = message.key.id

            if (!jid || !id) continue

            // Autorizar únicamente tu chat privado
            if (!usuarioAutorizado(message)) continue

            // Permitir comandos enviados desde tu cuenta
            // No ignorar message.key.fromMe

            // Evitar mensajes duplicados
            if (mensajesProcesados.has(id)) continue

            // Ignorar mensajes antiguos
            const timestamp =
                Number(message.messageTimestamp) * 1000

            if (!Number.isFinite(timestamp)) continue

            if (Date.now() - timestamp > 60_000) continue

            // Obtener texto o botón
            const textoOriginal = obtenerTexto(message)
            const solicitudEvento = typeof textoOriginal === 'string'
                ? parseEventRequest(textoOriginal)
                : null
            const candidatoEvento = typeof textoOriginal === 'string' &&
                /^Hola, quiero consultar por un evento\./i.test(textoOriginal.trim())

            if (candidatoEvento) {
                if (!solicitudEvento ||
                    solicitudEvento.nombre.length > 120 ||
                    solicitudEvento.tipo_evento.length > 120 ||
                    solicitudEvento.descripcion.length > 3000 ||
                    !/^[+()\d\s.-]{7,25}$/.test(solicitudEvento.numero)) {
                    await sock.sendMessage(jid, {
                        text: '⚠️ La solicitud de evento está incompleta o contiene datos inválidos. Revisa nombre, teléfono, tipo y descripción.'
                    })
                    continue
                }

                try {
                    await enviarSolicitudEvento(solicitudEvento)
                    await sock.sendMessage(jid, {
                        text: '✅ Recibimos tu solicitud de evento. Nos pondremos en contacto contigo.'
                    })
                } catch (error) {
                    console.error('❌ Error al enviar evento a n8n:', error.message)
                    await sock.sendMessage(jid, {
                        text: '❌ No pudimos registrar tu solicitud ahora. Inténtalo más tarde.'
                    })
                }
                continue
            }

            const texto = obtenerComando(message)

            if (!texto) continue

            // Registrar mensaje procesado
            registrarMensaje(id)

            console.log(`📩 Comando recibido: ${texto}`)

            try {

                switch (texto) {

                    // ═══════════ MENÚ ═══════════

                    case '!menu':
                    case 'menu':
                    case 'menú':

                        await enviarMenu(sock, jid)

                        console.log('✅ Menú enviado')

                        break

                    // ═══════════ SALUDO ═══════════

                    case '!saludo':
                    case 'saludo':

                        await sock.sendMessage(jid, {
                            text: '¡Hola! 👋 Espero que tengas un excelente día.'
                        })

                        console.log('✅ Saludo enviado')

                        break

                    // ═══════════ HORA ═══════════

                    case '!hora':
                    case 'hora': {

                        const hora =
                            new Date().toLocaleTimeString(
                                'es-CL',
                                {
                                    timeZone: ZONA_HORARIA,
                                    hour: '2-digit',
                                    minute: '2-digit',
                                    second: '2-digit',
                                    hour12: false
                                }
                            )

                        await sock.sendMessage(jid, {
                            text: `🕒 *Hora actual de Chile:* ${hora}`
                        })

                        console.log('✅ Hora enviada')

                        break
                    }

                    // ═══════════ ESTADO DEL BOT ═══════════

                    case '!n8n':
                    case 'n8n': {
                        if (!N8N_WEBHOOK_URL || !N8N_TOKEN) {
                            await sock.sendMessage(jid, { text: 'n8n todavía no está configurado.' })
                            break
                        }
                        try {
                            const response = await fetch(N8N_WEBHOOK_URL, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${N8N_TOKEN}` },
                                body: JSON.stringify({ command: 'ping' }),
                                signal: AbortSignal.timeout(15000)
                            })
                            if (!response.ok) throw new Error('Webhook no disponible')
                            await sock.sendMessage(jid, { text: '✅ n8n respondió correctamente.' })
                        } catch {
                            await sock.sendMessage(jid, { text: '❌ No se pudo conectar con n8n.' })
                        }
                        break
                    }
                    case '!estado':
                    case 'estado':

                        await sock.sendMessage(jid, {
                            text:
                                '🟢 *BOT OPERATIVO*\n\n' +
                                '✅ Conectado a WhatsApp\n' +
                                '🔒 Modo privado activo\n' +
                                '⚡ Sistema funcionando'
                        })

                        break

                    // ═══════════ IGNORAR OTROS MENSAJES ═══════════

                    default:
                        break
                }

            } catch (error) {

                console.error(
                    '❌ Error al responder:',
                    error.message
                )
            }
        }
    })
}

// ═══════════ INICIAR BOT ═══════════

connectToWhatsApp().catch(console.error)
