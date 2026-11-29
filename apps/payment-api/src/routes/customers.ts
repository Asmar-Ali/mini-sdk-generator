import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { requireScope } from "../auth.js";
import { notFound } from "../errors.js";
import { paginate } from "../pagination.js";
import type { Customer, Store } from "../store.js";
import { pageQuery, parse } from "../validation.js";

const listQuery = z.strictObject(pageQuery);
const createBody = z.strictObject({
  name: z.string().min(1).max(100),
  email: z.email().max(254),
});

export function customersRouter(store: Store): Router {
  const router = Router();

  router.get("/", requireScope("payments:read"), (req, res) => {
    res.json(paginate(store.customers, parse(listQuery, req.query)));
  });

  router.post("/", requireScope("payments:write"), (req, res) => {
    const input = parse(createBody, req.body);
    const customer: Customer = { id: randomUUID(), ...input, createdAt: new Date().toISOString() };
    store.customers.push(customer);
    res.status(201).json(customer);
  });

  router.get("/:id", requireScope<{ id: string }>("payments:read"), (req, res) => {
    const customer = store.customers.find((candidate) => candidate.id === req.params.id);
    if (!customer) throw notFound("Customer not found");
    res.json(customer);
  });

  return router;
}
