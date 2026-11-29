import type { Express } from "express";
import request from "supertest";
import { loadSeedCredentials } from "../src/credentials.js";

const credentials = loadSeedCredentials();
export const apiKey = (id: string) => credentials.apiKeys.find((key) => key.id === id)!.key;
export const client = (id: string) => credentials.clients.find((candidate) => candidate.id === id)!;

/** Supertest requests that carry the full-access API key. */
export function authorized(app: Express, key = apiKey("full")) {
  const agent = request(app);
  return {
    get: (url: string) => agent.get(url).set("x-api-key", key),
    post: (url: string) => agent.post(url).set("x-api-key", key),
  };
}

export async function accessToken(app: Express, clientId = "lab-client"): Promise<string> {
  const response = await request(app)
    .post("/oauth/token")
    .type("form")
    .send({ grant_type: "client_credentials", client_id: clientId, client_secret: client(clientId).secret })
    .expect(200);
  return response.body.access_token as string;
}
