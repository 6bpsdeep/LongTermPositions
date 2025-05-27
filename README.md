# GCC Trade Alert Bot

A Telegram bot that receives and forwards GCC trading alerts to subscribed users.

## Setup

1. Clone the repository
2. Install dependencies:
   ```bash
   npm install
   ```
3. Create a `.env` file with:
   ```
   TELEGRAM_BOT_TOKEN=your_bot_token
   SUBSCRIPTION_PASSWORD=your_password
   PORT=3000
   ```

## Development

Run the bot locally:
```bash
npm start
```

## Deployment

### Render Setup

1. Create a new Web Service on Render
2. Connect your GitHub repository
3. Set the following:
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Environment Variables:
     - `TELEGRAM_BOT_TOKEN`
     - `SUBSCRIPTION_PASSWORD`
     - `SUBSCRIBERS_FILE=/opt/render/project/src/data/subscribers.json`

## Usage

1. Start the bot: `/start`
2. Subscribe: `/subscribe <password>`
3. Unsubscribe: `/unsubscribe`
4. Help: `/help`

## Alert Format

The bot expects alerts in this JSON format:
```json
{
  "symbol": "AAPL",
  "exchange": "NASDAQ",
  "tradeType": "LONG",
  "entryPrice": 150.00,
  "stopLoss": 145.00,
  "takeProfit": 160.00,
  "message": "Optional additional message"
}
``` 