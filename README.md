# GreenBasket Server

GreenBasket Server is a REST API for a smart grocery marketplace and delivery platform. It manages products, stores, carts, orders, payments, and customer workflows using MongoDB for persistent data storage.

## Important Features

- User, manager, and admin authorization using stored session tokens
- Store and product creation, listing, updating, and deletion
- Category and inventory management
- Shopping carts and order processing
- Customer order and payment dashboards
- Secure Stripe Checkout for marketplace payments
- Stripe webhook handling for paid transactions
- Checkout rate limiting and CORS protection
- Admin and manager reporting

## Technology Stack

- **Runtime:** Node.js
- **Framework:** Express 5
- **Database:** MongoDB
- **Payments:** Stripe
- **Environment variables:** dotenv
- **Cross-origin requests:** CORS
- **Security:** express-rate-limit
- **Module format:** ES Modules

## Installation Instructions

### Prerequisites

Install the following tools:

- Node.js 18 or later
- npm
- A MongoDB database
- A Stripe account
- A GreenBasket frontend running at the URL used for `BASE_URI`

### Steps

1. Clone the repository and enter the server directory:

   ```bash
   git clone <repository-url>
   cd GreenBasket_server
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

3. Create a `.env` file in the project root:

   ```env
   BASE_URI=http://localhost:3000
   MONGODB_URI=your_mongodb_connection_string
   MONGODB_DB_NAME=greenbasket
   STRIPE_SECRET_KEY=your_stripe_secret_key
   STRIPE_PUBLISHABLE_KEY=your_stripe_publishable_key
   STRIPE_WEBHOOK_SECRET=your_stripe_webhook_secret
   ```

4. Use the MongoDB database and collection names expected by the server:

   - Database: `greenbasket`
   - Collections: `stores`, `categories`, `products`, `carts`, `orders`, `payments`, `user`, and `session`

   The `session` collection must contain a session document with `token` and `userId` fields. Users must contain a `role` field so `admin` permissions can be verified.

## How to Run the Project Locally

1. Start the API server:

   ```bash
   node index.js
   ```

   The server listens on `http://localhost:8000`.

2. Start the frontend at `http://localhost:3000`, or update `BASE_URI` to match the frontend URL.

3. For local Stripe webhook testing, install and use the Stripe CLI:

   ```bash
   stripe login
   stripe listen --forward-to localhost:8000/webhook
   ```

   Copy the webhook signing secret printed by the Stripe CLI into `STRIPE_WEBHOOK_SECRET` in `.env`, then restart the server.

4. Verify that the API is running by requesting the public services endpoint:

   ```bash
   curl http://localhost:8000/services
   ```
