import makeWASocket, {
    DisconnectReason,
    useMultiFileAuthState,
    generateWAMessageFromContent,
    jidNormalizedUser,
    areJidsSameUser,
    proto
} from '@whiskeysockets/baileys'

import qrcode from 'qrcode-terminal'

// ═══════════ CONFIGURACIÓN ═══════════

const NUMERO_PERMITIDO = '56963451962'

const ZONA_HORARIA = 'America/Santiago'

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
                        text: 'Asistente automático'
                    },
                    nativeFlowMessage: {
                        buttons: [
                            {
                                name: 'quick_reply',
                                buttonParamsJson: JSON.stringify({
                                    display_text: '🕒 Consultar hora',
                                    id: 'hora'
                                })
                            },
                            {
                                name: 'quick_reply',
                                buttonParamsJson: JSON.stringify({
                                    display_text: '👋 Saludar',
                                    id: 'saludo'
                                })
                            },
                            {
                                name: 'quick_reply',
                                buttonParamsJson: JSON.stringify({
                                    display_text: '📋 Mostrar menú',
                                    id: 'menu'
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

// ═══════════ LEER MENSAJES Y BOTONES ═══════════

function obtenerComando(message) {
    let contenido = message.message

    if (!contenido) return null

    while (
        contenido?.viewOnceMessage?.message ||
        contenido?.viewOnceMessageV2?.message ||
        contenido?.ephemeralMessage?.message
    ) {
        contenido =
            contenido.viewOnceMessage?.message ||
            contenido.viewOnceMessageV2?.message ||
            contenido.ephemeralMessage?.message
    }

    let texto =
        contenido?.conversation ||
        contenido?.extendedTextMessage?.text ||
        contenido?.buttonsResponseMessage?.selectedButtonId ||
        contenido?.templateButtonReplyMessage?.selectedId ||
        contenido?.listResponseMessage?.singleSelectReply
            ?.selectedRowId

    const respuesta =
        contenido?.interactiveResponseMessage
            ?.nativeFlowResponseMessage?.paramsJson

    if (respuesta) {
        try {
            const params = JSON.parse(respuesta)
            texto = params.id || texto
        } catch (error) {
            console.error('Error al leer botón:', error.message)
        }
    }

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
        markOnlineOnConnect: false
    })

    // ═══════════ ESTADO DE CONEXIÓN ═══════════

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update

        if (qr) {
            console.log('Escanea el código QR:')
            qrcode.generate(qr, { small: true })
        }

        if (connection === 'close') {
            const statusCode =
                lastDisconnect?.error?.output?.statusCode

            const shouldReconnect =
                statusCode !== DisconnectReason.loggedOut

            console.log(
                'Conexión cerrada. Reconectar:',
                shouldReconnect
            )

            if (shouldReconnect) {
                setTimeout(() => {
                    connectToWhatsApp().catch(console.error)
                }, 3000)
            }
        }

        if (connection === 'open') {
            console.log('✅ ¡Bot conectado a WhatsApp!')
            console.log('✅ Botonera interactiva habilitada')
            console.log('🔒 Usuario autorizado:', NUMERO_PERMITIDO)
        }
    })

    // ═══════════ GUARDAR SESIÓN ═══════════

    sock.ev.on('creds.update', saveCreds)

    // ═══════════ RECEPCIÓN DE MENSAJES ═══════════

    sock.ev.on('messages.upsert', async (event) => {
        if (event.type !== 'notify') return

        for (const message of event.messages) {

const jid = message.key.remoteJid

if (!jid) continue

const numeroAutorizado =
    `${NUMERO_PERMITIDO}@s.whatsapp.net`

// Ignorar grupos
if (jid.endsWith('@g.us')) continue

// Comprobar el número autorizado
const identificadores = [
    jid,
    message.key.remoteJidAlt
].filter(Boolean)

const autorizado = identificadores.some(id =>
    areJidsSameUser(
        jidNormalizedUser(id),
        numeroAutorizado
    )
)

if (!autorizado) continue

            // Ignorar mensajes antiguos
            const timestamp =
                Number(message.messageTimestamp) * 1000

            if (Date.now() - timestamp > 60_000) continue

            // Obtener texto o ID del botón
            const texto = obtenerComando(message)

            if (!texto) continue

            const autor =
                message.key.participant || 'desconocido'

            console.log(`📩 ${autor}: ${texto}`)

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

                    case 'saludo':

                        await sock.sendMessage(jid, {
                            text: '¡Hola! 👋 ¿Cómo están? Espero que tengan un excelente día.'
                        })

                        break

                    // ═══════════ HORA ═══════════

                    case 'hora': {

                        const hora = new Date().toLocaleTimeString(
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

                        break
                    }

                    // Ignorar conversaciones normales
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
