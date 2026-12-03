import makeWASocket, {
    DisconnectReason,
    useMultiFileAuthState
} from '@whiskeysockets/baileys'
import qrcode from 'qrcode-terminal'
import fs from 'fs'

async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys')
    const sock = makeWASocket({ auth: state })

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update
        if (qr) qrcode.generate(qr, { small: true })

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut
            console.log('Conexión cerrada, reconectando:', shouldReconnect)
            if (shouldReconnect) connectToWhatsApp()
        } else if (connection === 'open') {
            console.log('✅ Conectado. Escaneando chats y grupos...\n')
            escanearChats(sock)
        }
    })

    sock.ev.on('creds.update', saveCreds)
}

async function escanearChats(sock) {
    try {
        // Esperar un poco para que sincronicen los contactos
        await new Promise(r => setTimeout(r, 3000))

        // ---------- GRUPOS ----------
        const grupos = await sock.groupFetchAllParticipating()
        const listaGrupos = Object.values(grupos).map(g => ({
            id: g.id,
            nombre: g.subject,
            participantes: g.participants?.length || 0,
            descripcion: g.desc || '',
            creado: g.creation
                ? new Date(g.creation * 1000).toLocaleString('es-CL')
                : ''
        }))

        console.log('═══════════════ GRUPOS ═══════════════')
        listaGrupos.forEach((g, i) => {
            console.log(`${i + 1}. ${g.nombre}`)
            console.log(`   ID: ${g.id}`)
            console.log(`   Participantes: ${g.participantes}`)
            console.log(`   Creado: ${g.creado}\n`)
        })

        // ---------- CHATS INDIVIDUALES (contactos con los que has conversado) ----------
        const chatsIndividuales = []
        const vistos = new Set()

        // Los chats aparecen en los eventos de conversación; usamos los contacts del store
        const contacts = sock.authState?.creds?.contacts || {}

        for (const [jid, contacto] of Object.entries(contacts)) {
            if (!jid.endsWith('@s.whatsapp.net')) continue
            if (vistos.has(jid)) continue
            vistos.add(jid)
            chatsIndividuales.push({
                id: jid,
                nombre: contacto?.name || contacto?.notify || jid.split('@')[0]
            })
        }

        console.log('═══════════════ CHATS INDIVIDUALES ═══════════════')
        chatsIndividuales.forEach((c, i) => {
            console.log(`${i + 1}. ${c.nombre}`)
            console.log(`   ID: ${c.id}\n`)
        })

        // ---------- GUARDAR EN JSON ----------
        const resultado = {
            fecha: new Date().toLocaleString('es-CL'),
            totalGrupos: listaGrupos.length,
            totalChats: chatsIndividuales.length,
            grupos: listaGrupos,
            chats: chatsIndividuales
        }

        fs.writeFileSync(
            'mis-chats.json',
            JSON.stringify(resultado, null, 2),
            'utf-8'
        )
        console.log(`📄 Resumen guardado en mis-chats.json`)
        console.log(`   ${listaGrupos.length} grupos y ${chatsIndividuales.length} chats encontrados`)

        // Cerrar sesión limpiamente al terminar
        setTimeout(() => process.exit(0), 2000)
    } catch (err) {
        console.error('Error al escanear:', err.message)
        process.exit(1)
    }
}

connectToWhatsApp()