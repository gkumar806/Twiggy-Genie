import { EventEmitter } from "node:events";
import { prisma, OrderStatus } from "@twiggy/database";

export const orderEvents = new EventEmitter();

const LIFECYCLE: OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

const activeTimers = new Map<string, NodeJS.Timeout>();

function getStageIntervalMs(): number {
  const raw = Number(process.env.ORDER_SIM_INTERVAL_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 10_000;
}

export function stopOrderSimulation(orderId: string): void {
  const timer = activeTimers.get(orderId);
  if (timer) {
    clearTimeout(timer);
    activeTimers.delete(orderId);
  }
}

export function startOrderSimulation(orderId: string): void {
  stopOrderSimulation(orderId);

  const scheduleNext = () => {
    const timer = setTimeout(async () => {
      try {
        const order = await prisma.order.findUnique({
          where: { id: orderId },
          select: {
            status: true,
            userId: true,
            restaurant: { select: { name: true } },
          },
        });
        if (!order || order.status === "CANCELLED" || order.status === "DELIVERED") {
          activeTimers.delete(orderId);
          return;
        }

        const idx = LIFECYCLE.indexOf(order.status);
        if (idx === -1 || idx >= LIFECYCLE.length - 1) {
          activeTimers.delete(orderId);
          return;
        }

        const nextStatus = LIFECYCLE[idx + 1];
        await prisma.order.updateMany({
          where: { id: orderId, status: order.status },
          data: { status: nextStatus },
        });

        orderEvents.emit("status", {
          userId: order.userId,
          orderId,
          status: nextStatus,
          restaurantName: order.restaurant.name,
        });

        if (nextStatus !== "DELIVERED") {
          scheduleNext();
        } else {
          activeTimers.delete(orderId);
        }
      } catch (err) {
        console.error(`Order simulator error for ${orderId}:`, err);
        activeTimers.delete(orderId);
      }
    }, getStageIntervalMs());

    // Don't block Node process exit during tests
    timer.unref?.();
    activeTimers.set(orderId, timer);
  };

  scheduleNext();
}
