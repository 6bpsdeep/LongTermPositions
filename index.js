require('dotenv').config();
const express = require('express');
const axios = require('axios');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.text({ type: '*/*' }));
app.use((req, res, next) => {
  if (typeof req.body === 'string' && req.body.trim().startsWith('{')) {
    try {
      req.body = JSON.parse(req.body);
    } catch (e) {
      // leave as string if not valid JSON
    }
  }
  next();
});
app.use(express.json());

// Security configuration
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const SUBSCRIBERS_FILE = process.env.SUBSCRIBERS_FILE || path.join(__dirname, 'data', 'subscribers.json');
const SUBSCRIPTION_PASSWORD = process.env.SUBSCRIPTION_PASSWORD || 'default_password';

// Add at the top with other constants
const processedUpdates = new Set();
const UPDATE_EXPIRY = 60000; // 1 minute

// Initialize subscribers file if it doesn't exist
if (!fs.existsSync(path.dirname(SUBSCRIBERS_FILE))) {
  fs.mkdirSync(path.dirname(SUBSCRIBERS_FILE), { recursive: true });
}
if (!fs.existsSync(SUBSCRIBERS_FILE)) {
  fs.writeFileSync(SUBSCRIBERS_FILE, JSON.stringify([]));
}

// Function to read subscribers
function getSubscribers() {
  const data = fs.readFileSync(SUBSCRIBERS_FILE, 'utf8');
  const subscribers = JSON.parse(data);
  console.log('[Subscribers] Current subscribers:', subscribers);
  return subscribers;
}

// Function to save subscribers
function saveSubscribers(subscribers) {
  fs.writeFileSync(SUBSCRIBERS_FILE, JSON.stringify(subscribers, null, 2));
  console.log('[Subscribers] Updated subscribers list:', subscribers);
}

// Function to escape special characters for MarkdownV2
function escapeMarkdown(text) {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&');
}

// Function to send message to a specific chat
async function sendTelegramMessage(chatId, message) {
  try {
    console.log(`[Send Message] Attempting to send message to ${chatId}:`, message);
    const response = await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      chat_id: chatId,
      text: message,
      parse_mode: 'MarkdownV2'
    });
    console.log(`[Send Message] Successfully sent message to ${chatId}`);
    return response.data;
  } catch (error) {
    console.error(`[Send Message] Error sending message to ${chatId}:`, error.response?.data || error.message);
    // Try sending without Markdown if Markdown fails
    try {
      const response = await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        chat_id: chatId,
        text: message.replace(/\\/g, ''),
        parse_mode: 'HTML'
      });
      console.log(`[Send Message] Successfully sent message to ${chatId} without Markdown`);
      return response.data;
    } catch (retryError) {
      console.error(`[Send Message] Error sending message without Markdown to ${chatId}:`, retryError.response?.data || retryError.message);
      throw retryError;
    }
  }
}

// Add this before any routes
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`, {
    ip: req.ip,
    userAgent: req.headers['user-agent'],
    body: req.body
  });
  next();
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

// Root endpoint
app.get('/', (req, res) => {
  res.json({
    service: 'GCC Trade Alert Bot',
    status: 'running',
    version: '1.0.0',
    endpoints: {
      root: '/',
      health: '/health',
      test: '/test',
      webhook: '/webhook'
    },
    timestamp: new Date().toISOString()
  });
});

// Test endpoint
app.get('/test', (req, res) => {
  res.json({
    message: 'Test endpoint is working',
    chatIds: getSubscribers(),
    botToken: TELEGRAM_BOT_TOKEN ? 'Configured' : 'Not configured',
    serverTime: new Date().toISOString()
  });
});

// Add this function after other utility functions
function isDuplicateUpdate(updateId) {
  if (!updateId) return false;
  
  const now = Date.now();
  // Clean up old entries
  for (const [id, timestamp] of processedUpdates.entries()) {
    if (now - timestamp > UPDATE_EXPIRY) {
      processedUpdates.delete(id);
    }
  }
  
  if (processedUpdates.has(updateId)) {
    return true;
  }
  
  processedUpdates.add(updateId);
  return false;
}

// Update webhook endpoint to handle both commands and alerts
app.post('/webhook', async (req, res) => {
  console.log('[Webhook] Received webhook data:', JSON.stringify(req.body, null, 2));
  
  try {
    const update = req.body;
    
    // Check for duplicate request
    if (isDuplicateUpdate(update.update_id)) {
      console.log('[Webhook] Duplicate request detected, ignoring');
      return res.status(200).send('Duplicate request ignored');
    }

    // Handle commands
    if (update.message && update.message.text) {
      const chatId = update.message.chat.id;
      const command = update.message.text.toLowerCase();
      
      console.log(`[Webhook] Processing command: ${command}`);
      console.log(`[Webhook] From user:`, JSON.stringify(update.message.from, null, 2));
      console.log(`[Webhook] Chat ID: ${chatId}`);

      if (command.startsWith('/')) {
        if (command === '/start') {
          const welcomeMessage = 'Welcome to the GCC Trade Alert Bot\\! 🎯\n\n' +
            'Use these commands to manage your alerts:\n\n' +
            '📥 /subscribe \\<password\\> \\- Start receiving alerts\n' +
            '📤 /unsubscribe \\- Stop receiving alerts\n' +
            '👥 /subscribers \\- List all subscribers \\(admin only\\)\n' +
            '❓ /help \\- Show this help message';
          
          await sendTelegramMessage(chatId, welcomeMessage);
        }
        else if (command === '/subscribers') {
          const subscribers = getSubscribers();
          if (!subscribers || subscribers.length === 0) {
            await sendTelegramMessage(chatId, 'No subscribers yet\\.');
          } else {
            let message = '📊 *Current Subscribers:*\n\n';
            subscribers.forEach((subId, index) => {
              message += `${index + 1}\\. Chat ID: \`${subId}\`\n`;
            });
            message += `\nTotal subscribers: ${subscribers.length}`;
            await sendTelegramMessage(chatId, message);
          }
        }
        else if (command.startsWith('/subscribe')) {
          const password = command.split(' ')[1];
          if (!password) {
            await sendTelegramMessage(chatId, 'Please provide a password\\. Usage: /subscribe \\<password\\>');
            return res.status(200).send('OK');
          }
          
          if (password.toLowerCase() === SUBSCRIPTION_PASSWORD.toLowerCase()) {
            const subscribers = getSubscribers();
            if (!subscribers.includes(chatId)) {
              subscribers.push(chatId);
              saveSubscribers(subscribers);
              await sendTelegramMessage(chatId, '✅ Successfully subscribed to alerts\\!');
            } else {
              await sendTelegramMessage(chatId, 'You are already subscribed to alerts\\.');
            }
          } else {
            await sendTelegramMessage(chatId, '❌ Invalid password\\. Please try again\\.');
          }
        }
        else if (command === '/unsubscribe') {
          const subscribers = getSubscribers();
          const updatedSubscribers = subscribers.filter(id => id !== chatId);
          saveSubscribers(updatedSubscribers);
          await sendTelegramMessage(chatId, 'You have been unsubscribed from alerts\\.');
        }
        else if (command === '/help') {
          const helpMessage = 'GCC Trade Alert Bot Help:\n\n' +
            'This bot provides real\\-time GCC trading signals and alerts\\.\n\n' +
            'Commands:\n' +
            '/start \\- Start the bot\n' +
            '/subscribe \\<password\\> \\- Subscribe to alerts\n' +
            '/unsubscribe \\- Unsubscribe from alerts\n' +
            '/help \\- Show this help message';
          
          await sendTelegramMessage(chatId, helpMessage);
        }
        return res.status(200).send('OK');
      }
    }

    // Handle GCC trade alerts
    const subscribers = getSubscribers();
    if (subscribers.length === 0) {
      console.log('[Webhook] No subscribers to send alert to');
      return res.status(200).send('OK');
    }

    // Parse the alert data if it's a string
    let alertData = update;
    if (typeof update === 'string') {
      // Check if it's a Saty ATR alert (starts with "Trade: 🟢" or "Trade: 🔴")
      if (update.includes('Trade: 🟢') || update.includes('Trade: 🔴')) {
        // This is a Saty ATR alert, wrap it in a message field
        alertData = { message: update };
      } else {
        // Try to parse as JSON
        try {
          alertData = JSON.parse(update);
        } catch (error) {
          console.error('[Webhook] Error parsing alert data:', error);
          return res.status(400).send('Invalid alert format');
        }
      }
    }

    // NEW: If alertData has a 'message' field that is a JSON string, parse it
    if (alertData && typeof alertData.message === 'string' && alertData.message.trim().startsWith('{')) {
      try {
        alertData = JSON.parse(alertData.message);
      } catch (error) {
        // If parsing fails, just continue with the original alertData
      }
    }

    // Format the alert message
    const alertMessage = formatAlertMessage(alertData);
    
    // Send to all subscribers
    for (const chatId of subscribers) {
      try {
        await sendTelegramMessage(chatId, alertMessage);
      } catch (error) {
        console.error(`[Webhook] Error sending alert to ${chatId}:`, error);
      }
    }
    
    return res.status(200).send('OK');
  } catch (err) {
    console.error('[Webhook] Error:', err);
    res.status(500).json({
      error: 'Failed to process webhook',
      details: err.response?.data || err.message
    });
  }
});

// Function to format GCC trade alert message
function formatAlertMessage(alert) {
  try {
    let message = '';

    // Handle Saty ATR Signals alerts (new format)
    if (alert.message && typeof alert.message === 'string') {
      const alertText = alert.message;
      if (alertText.includes('Trade: 🟢 Long') || alertText.includes('Trade: 🔴 Short')) {
        // Parse the Saty ATR alert format
        const lines = alertText.split('\n');
        const tradeLine = lines[0];
        const isLong = tradeLine.includes('🟢 Long');
        
        message = isLong ? '🟢 *Saty ATR Long Signal* 🟢\n\n' : '🔴 *Saty ATR Short Signal* 🔴\n\n';
        
        // Extract data from the alert message
        for (const line of lines) {
          if (line.includes('Ticker:')) {
            const ticker = line.split('Ticker: ')[1];
            message += `Symbol: \`${escapeMarkdown(ticker)}\`\n`;
          } else if (line.includes('Company Name:')) {
            const company = line.split('Company Name: ')[1];
            message += `Company: \`${escapeMarkdown(company)}\`\n`;
          } else if (line.includes('Trade Price:')) {
            const price = line.split('Trade Price: ')[1];
            message += `Entry Price: \`${escapeMarkdown(price)}\`\n`;
          } else if (line.includes('Take Profit 1:')) {
            const tp1 = line.split('Take Profit 1: ')[1];
            message += `Take Profit 1: \`${escapeMarkdown(tp1)}\`\n`;
          } else if (line.includes('Take Profit 2:')) {
            const tp2 = line.split('Take Profit 2: ')[1];
            message += `Take Profit 2: \`${escapeMarkdown(tp2)}\`\n`;
          } else if (line.includes('Stop Loss:')) {
            const sl = line.split('Stop Loss: ')[1];
            message += `Stop Loss: \`${escapeMarkdown(sl)}\`\n`;
          }
        }
        
        return message;
      }
    }

    // Handle US Stocks alerts
    if (alert.type === 'entry' || alert.type === 'exit') {
      if (alert.type === 'exit') {
        // Exit message
        message = '🔴 *Trade Exit Alert* 🔴\n\n';
        message += `Company: \`${escapeMarkdown(alert.companyName)}\`\n`;
        message += `Market: \`${escapeMarkdown(alert.market)}\`\n`;
        message += `Symbol: \`${escapeMarkdown(alert.symbol)}\`\n`;
        message += `Type: \`${escapeMarkdown(alert.tradeType)}\`\n`;
        message += `Exit Price: \`${escapeMarkdown(alert.exitPrice)}\`\n`;
        if (alert.time) {
          message += `Time: \`${escapeMarkdown(alert.time)}\`\n`;
        }
      } else {
        // Entry message
        message = '🟢 *New Trade Alert* 🟢\n\n';
        message += `Company: \`${escapeMarkdown(alert.companyName)}\`\n`;
        message += `Market: \`${escapeMarkdown(alert.market)}\`\n`;
        message += `Symbol: \`${escapeMarkdown(alert.symbol)}\`\n`;
        message += `Type: \`${escapeMarkdown(alert.tradeType)}\`\n`;
        message += `Entry Price: \`${escapeMarkdown(alert.entryPrice)}\`\n`;
        if (alert.stopLoss) {
          message += `Stop Loss: \`${escapeMarkdown(Number(alert.stopLoss).toFixed(2))}\`\n`;
        }
        if (alert.takeProfit) {
          message += `Take Profit: \`${escapeMarkdown(Number(alert.takeProfit).toFixed(2))}\`\n`;
        }
        if (alert.time) {
          message += `Time: \`${escapeMarkdown(alert.time)}\`\n`;
        }
      }
    }
    // Handle GCC trade alerts
    else if (alert.type === 'gcc_trade_alert') {
      if (alert.action && alert.action.startsWith('EXIT_')) {
        // Exit message
        message = '🔴 *GCC Trade Exit* 🔴\n\n';
        message += `Company: \`${escapeMarkdown(alert.companyName)}\`\n`;
        message += `Market: \`${escapeMarkdown(alert.market)}\`\n`;
        message += `Symbol: \`${escapeMarkdown(alert.symbol)}\`\n`;
        message += `Type: \`${escapeMarkdown(alert.action.replace('EXIT_', '').toUpperCase())}\`\n`;
        message += `Exit Price: \`${escapeMarkdown(alert.entry)}\`\n`;
        if (alert.time) {
          message += `Time: \`${escapeMarkdown(alert.time)}\`\n`;
        }
      } else {
        // Entry message
        message = '🟢 *New GCC Trade* 🟢\n\n';
        message += `Company: \`${escapeMarkdown(alert.companyName)}\`\n`;
        message += `Market: \`${escapeMarkdown(alert.market)}\`\n`;
        message += `Symbol: \`${escapeMarkdown(alert.symbol)}\`\n`;
        message += `Type: \`${escapeMarkdown(alert.action.toUpperCase())}\`\n`;
        message += `Entry Price: \`${escapeMarkdown(alert.entry)}\`\n`;
        if (alert.stop_loss) {
          message += `Stop Loss: \`${escapeMarkdown(Number(alert.stop_loss).toFixed(2))}\`\n`;
        }
        if (alert.take_profit) {
          message += `Take Profit: \`${escapeMarkdown(Number(alert.take_profit).toFixed(2))}\`\n`;
        }
        if (alert.time) {
          message += `Time: \`${escapeMarkdown(alert.time)}\`\n`;
        }
      }
    } else {
      // Handle other types of alerts
      message = '🚨 *Trade Alert* 🚨\n\n';
      if (alert.companyName) {
        message += `Company: \`${escapeMarkdown(alert.companyName)}\`\n`;
      }
      if (alert.market) {
        message += `Market: \`${escapeMarkdown(alert.market)}\`\n`;
      }
      if (alert.symbol) {
        message += `Symbol: \`${escapeMarkdown(alert.symbol)}\`\n`;
      }
      if (alert.exchange) {
        message += `Exchange: \`${escapeMarkdown(alert.exchange)}\`\n`;
      }
      if (alert.tradeType) {
        message += `Trade Type: \`${escapeMarkdown(alert.tradeType)}\`\n`;
      }
      if (alert.entryPrice) {
        message += `Entry Price: \`${escapeMarkdown(Number(alert.entryPrice).toFixed(2))}\`\n`;
      }
      if (alert.stopLoss) {
        message += `Stop Loss: \`${escapeMarkdown(Number(alert.stopLoss).toFixed(2))}\`\n`;
      }
      if (alert.takeProfit) {
        message += `Take Profit: \`${escapeMarkdown(Number(alert.takeProfit).toFixed(2))}\`\n`;
      }
      if (alert.message) {
        message += `\n${escapeMarkdown(alert.message)}`;
      }
    }
    return message;
  } catch (error) {
    console.error('[Format Alert] Error formatting alert message:', error);
    return '🚨 *Trade Alert*\n\n' + escapeMarkdown(JSON.stringify(alert));
  }
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Test the server at http://localhost:${PORT}/test`);
}); 