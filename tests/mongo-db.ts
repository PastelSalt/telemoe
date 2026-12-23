// A throwaway MongoDB database. The tests write to the server named and drop what they made, so name only a
// throwaway one in TELEMOE_TEST_MONGODB_URL.
import { randomBytes } from 'node:crypto';
import { MongoClient } from 'mongodb';

export const mongoAddress = process.env.TELEMOE_TEST_MONGODB_URL;

export async function mongoDatabase() {
  const client = await new MongoClient(mongoAddress!).connect();
  const db = client.db(`telemoe_test_${randomBytes(6).toString('hex')}`);
  const all = (name: string) => db.collection(name).find({}, { projection: { _id: 0 } }).toArray();
  const reset = () => db.dropDatabase();
  const close = async () => {
    await db.dropDatabase();
    await client.close();
  };
  return { db, all, reset, close };
}
