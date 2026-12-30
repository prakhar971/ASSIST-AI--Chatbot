import { MongoClient } from "mongodb";

const demoOrders = [
  ["1001", { status: "Shipped", detail: "Expected within two business days." }],
  ["1002", { status: "Preparing for shipment", detail: "The warehouse is packing it." }],
  ["1003", { status: "Delivered", detail: "The demo carrier marked it delivered." }],
  ["1846", { status: "Confirmed", detail: "The warehouse will begin preparing it next business day." }],
  ["2375", { status: "Out for delivery", detail: "The carrier expects to deliver it by the end of the day." }],
  ["3190", { status: "Backordered", detail: "The item is expected back in stock next week." }],
  ["4628", { status: "Delivery delayed", detail: "The carrier is updating the delivery estimate." }],
  ["5704", { status: "Ready for pickup", detail: "The order is available at the pickup counter." }],
  ["6832", { status: "Cancelled", detail: "The cancellation was confirmed before shipment." }],
  ["7941", { status: "Return received", detail: "The warehouse received the return and is reviewing it." }],
];

export function createDatabase(uri = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/assist") {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 2_000, socketTimeoutMS: 4_000 });
  const database = client.db("assist");
  const orders = database.collection("orders");
  const conversations = database.collection("conversations");
  const messages = database.collection("messages");
  const summaries = database.collection("summaries");
  let ready;

  async function initialize() {
    await client.connect();
    await Promise.all([
      orders.createIndex({ orderNumber: 1 }, { unique: true }),
      conversations.createIndex({ updatedAt: -1 }),
      messages.createIndex({ conversationId: 1, createdAt: 1, _id: 1 }),
      summaries.createIndex({ conversationId: 1, createdAt: 1, _id: 1 }),
    ]);
    await orders.bulkWrite(demoOrders.map(([orderNumber, order]) => ({
      updateOne: {
        filter: { orderNumber },
        update: { $setOnInsert: { orderNumber, ...order, updatedAt: new Date() } },
        upsert: true,
      },
    })), { ordered: false });
  }

  function connect() {
    ready ??= initialize().catch((error) => {
      ready = undefined;
      throw error;
    });
    return ready;
  }

  async function touchConversation(id, title = "New conversation") {
    const now = new Date();
    await conversations.updateOne({ _id: id }, {
      $setOnInsert: { title, createdAt: now },
      $set: { updatedAt: now },
    }, { upsert: true });
  }

  async function refreshTitle(conversationId) {
    const first = await messages.findOne({ conversationId, role: "user", deletedAt: { $exists: false } }, {
      sort: { createdAt: 1, _id: 1 }, projection: { content: 1 },
    });
    await conversations.updateOne({ _id: conversationId }, {
      $set: { title: first?.content.slice(0, 80) || "New conversation", updatedAt: new Date() },
    });
  }

  return {
    connect,
    close: () => client.close(),
    async findOrder(orderNumber) {
      await connect();
      return orders.findOne({ orderNumber }, { projection: { _id: 0, orderNumber: 1, status: 1, detail: 1 } });
    },
    async listConversations() {
      await connect();
      return conversations.find({}, { projection: { title: 1, updatedAt: 1 } })
        .sort({ updatedAt: -1, _id: 1 }).limit(50).toArray();
    },
    async getConversation(id) {
      await connect();
      const conversation = await conversations.findOne({ _id: id });
      if (!conversation) return null;
      const [savedMessages, savedSummaries] = await Promise.all([
        messages.find({ conversationId: id, deletedAt: { $exists: false } }).sort({ createdAt: 1, _id: 1 }).toArray(),
        summaries.find({ conversationId: id }).sort({ createdAt: 1, _id: 1 }).toArray(),
      ]);
      return { ...conversation, messages: savedMessages, summaries: savedSummaries };
    },
    async saveMessage(conversationId, id, { role, source, content }) {
      await connect();
      await touchConversation(conversationId, role === "user" ? content.slice(0, 80) : undefined);
      const messageKey = { conversationId, messageId: id };
      const previous = await messages.findOne({ _id: messageKey }, { projection: { content: 1, deletedAt: 1 } });
      if (previous?.deletedAt || previous?.content === content) return;
      const now = new Date();
      const filter = { _id: messageKey, deletedAt: { $exists: false } };
      const fields = previous
        ? { $set: { content, editedAt: now } }
        : { $setOnInsert: { conversationId, role, source, content, createdAt: now } };
      try {
        await messages.updateOne(filter, fields, { upsert: !previous });
      } catch (error) {
        if (error.code !== 11000) throw error;
      }
      if (role === "user") await refreshTitle(conversationId);
    },
    async deleteMessage(conversationId, id) {
      await connect();
      const result = await messages.updateOne({ _id: { conversationId, messageId: id } }, {
        $set: { deletedAt: new Date() }, $unset: { content: "" },
      }, { upsert: true });
      if (result.modifiedCount) await refreshTitle(conversationId);
    },
    async deleteConversation(id) {
      await connect();
      const [conversationResult] = await Promise.all([
        conversations.deleteOne({ _id: id }),
        messages.deleteMany({ conversationId: id }),
        summaries.deleteMany({ conversationId: id }),
      ]);
      return conversationResult.deletedCount > 0;
    },
    async saveSummary(conversationId, id, content) {
      await connect();
      await touchConversation(conversationId);
      await summaries.updateOne({ _id: id }, {
        $setOnInsert: { conversationId, content, createdAt: new Date() },
      }, { upsert: true });
    },
  };
}
