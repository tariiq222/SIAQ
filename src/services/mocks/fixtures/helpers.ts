export const days = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
export const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

export const DEMO_PASSWORD = "demo1234";
