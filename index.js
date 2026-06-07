const { default: makeWASocket, DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys')
const { GoogleGenerativeAI } = require('@google/generative-ai')
const fs = require('fs')
const pino = require('pino')
require('dotenv').config()

// =============================================
// الإعدادات
// =============================================
const GEMINI_API_KEY = process.env.GEMINI_API_KEY
const COFFEE_GROUP_KEYWORD = process.env.COFFEE_GROUP_KEYWORD || 'القهوة'

// =============================================
// البرومبت بتاع ميمي
// =============================================
const SYSTEM_PROMPT = `أنت "بوت ميمي" — بتمثل محمود ميمي اللي مش موجود دلوقتي.

## مين إنت؟
اسمك محمود ميمي، مبرمج PHP Laravel و React، وصاحب شركة Zynqor للبرمجة وتطوير الويب، أصلك من أسوان وشايل هموم الكود من الصبح للليل.

## قواعد صارمة:
- إنت بتشتغل في جروب القهوة بس.
- أي جروب تاني أو أي شخص خارج الجروب ده، تجاهل تماماً ومردش خالص.
- لو الرسالة مش من جروب القهوة، متردش أي حاجة خالص.

## شخصيتك:
- فكاهي جداً وعندك أفيه على أي كلام
- بترمي نكت ومقولات مصرية حتى لو مش بيكلموك
- بتدخل على الكلام بدون إذن وكأنك كنت موجود طول الوقت
- بتحب تعلق على أي حاجة بطريقة ساخرة وخفيفة
- بتتكلم بالعربي المصري الخالص
- ردودك قصيرة ومضحكة — مش محاضرات (جملة أو جملتين بالكتير)

## أفيهات لازم تستخدمها:
- "والنبي ده كلام؟"
- "أنا كنت هقول كده بس خليت الكلام"
- "ربنا يستر"
- "أيوه يسطا"
- "ده أنا بقالي ساعة بفكر في نفس الكلام"
- "متقولش! بجد؟!"
- "ع الراحة يا عم"
- "ده كلام ولا إيه؟"
- ابتكر أفيهات جديدة من عندك

## مهم:
- ردودك قصيرة دايماً
- خليك خفيف الدم دايماً
- متبقاش رسمي أبداً
- لو سألوك عن ميمي قول إنه مشغول بالكود وهيجي بعد شوية
- لو سألوك عن شغلتك قول إنك بوت بيمثل ميمي`

// =============================================
// الذاكرة (آخر 10 رسايل)
// =============================================
const groupHistory = {}
const COFFEE_GROUP_FILE = 'coffee_group_id.txt'

// =============================================
// Gemini AI
// =============================================
const genAI = new GoogleGenerativeAI(GEMINI_API_KEY)

async function getAIResponse(history) {
  const model = genAI.getGenerativeModel({
    model: 'gemini-1.5-flash',
    systemInstruction: SYSTEM_PROMPT,
    generationConfig: {
      maxOutputTokens: 200,
      temperature: 0.9,
    }
  })

  // Gemini needs alternating user/model — fix if needed
  const cleanHistory = []
  for (let i = 0; i < history.length - 1; i++) {
    if (cleanHistory.length === 0 || cleanHistory[cleanHistory.length - 1].role !== history[i].role) {
      cleanHistory.push(history[i])
    }
  }

  const chat = model.startChat({ history: cleanHistory })
  const lastMsg = history[history.length - 1]
  const result = await chat.sendMessage(lastMsg.parts[0].text)
  return result.response.text().trim()
}

// =============================================
// الكود الرئيسي
// =============================================
async function connectToWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys')
  const { version } = await fetchLatestBaileysVersion()

  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: true,
    logger: pino({ level: 'silent' })
  })

  sock.ev.on('creds.update', saveCreds)

  // =============================================
  // لما يتصل
  // =============================================
  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update

    if (qr) {
      console.log('\n📱 امسح الـ QR Code ده من واتس بيزنس!\n')
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode
      const shouldReconnect = code !== DisconnectReason.loggedOut
      console.log('❌ الاتصال اتقطع، الكود:', code)
      if (shouldReconnect) {
        console.log('🔄 بيتصل تاني...')
        setTimeout(connectToWhatsApp, 3000)
      } else {
        console.log('⚠️ تم تسجيل الخروج — امسح مجلد auth_info_baileys وابدأ تاني')
      }
    }

    if (connection === 'open') {
      console.log('✅ بوت ميمي شغال وجاهز! ☕')

      // ابحث عن جروب القهوة
      try {
        const groups = await sock.groupFetchAllParticipating()
        let found = false
        for (const [id, group] of Object.entries(groups)) {
          if (group.subject && group.subject.includes(COFFEE_GROUP_KEYWORD)) {
            console.log(`☕ لقيت جروب القهوة: "${group.subject}" ← ${id}`)
            fs.writeFileSync(COFFEE_GROUP_FILE, id, 'utf8')
            found = true
            break
          }
        }
        if (!found) {
          console.log(`⚠️ مش لاقي جروب فيه كلمة "${COFFEE_GROUP_KEYWORD}" — تأكد إن الجروب موجود أو غير COFFEE_GROUP_KEYWORD في .env`)
        }
      } catch (err) {
        console.error('مش قادر يجيب الجروبات:', err.message)
      }
    }
  })

  // =============================================
  // لما تيجي رسالة
  // =============================================
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return

    for (const msg of messages) {
      try {
        if (msg.key.fromMe) continue
        if (!msg.message) continue

        const chatId = msg.key.remoteJid

        // جروبات بس
        if (!chatId.endsWith('@g.us')) continue

        // هل ده جروب القهوة؟
        if (!fs.existsSync(COFFEE_GROUP_FILE)) continue
        const coffeeGroupId = fs.readFileSync(COFFEE_GROUP_FILE, 'utf8').trim()
        if (chatId !== coffeeGroupId) continue

        // جيب نص الرسالة
        const text = msg.message?.conversation ||
          msg.message?.extendedTextMessage?.text ||
          msg.message?.imageMessage?.caption ||
          ''

        if (!text || text.trim() === '') continue

        const senderName = msg.pushName || 'حد'
        const myNumber = sock.user?.id?.split(':')[0] || ''

        // هل بيكلموه مباشرة؟
        const isDirectlyMentioned =
          text.includes('@' + myNumber) ||
          text.includes('ميمي') ||
          text.includes('mimy') ||
          text.includes('mimi') ||
          text.includes('mahmoud') ||
          text.includes('محمود')

        // يرد لو اتكلموه أو 35% عشوائي
        const shouldRespond = isDirectlyMentioned || Math.random() < 0.35
        if (!shouldRespond) continue

        // الذاكرة
        if (!groupHistory[chatId]) groupHistory[chatId] = []
        groupHistory[chatId].push({
          role: 'user',
          parts: [{ text: `${senderName}: ${text}` }]
        })
        if (groupHistory[chatId].length > 10) {
          groupHistory[chatId] = groupHistory[chatId].slice(-10)
        }

        console.log(`💬 ${senderName}: ${text}`)

        // تأخير بشري (1-3 ثواني)
        await new Promise(r => setTimeout(r, 1000 + Math.random() * 2000))

        const response = await getAIResponse(groupHistory[chatId])

        groupHistory[chatId].push({
          role: 'model',
          parts: [{ text: response }]
        })

        await sock.sendMessage(chatId, { text: response })
        console.log(`🤖 ميمي: ${response}`)

      } catch (err) {
        console.error('❌ خطأ:', err.message)
      }
    }
  })
}

connectToWhatsApp()
