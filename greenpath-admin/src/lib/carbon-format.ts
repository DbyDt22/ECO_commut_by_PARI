// Module 3 carbon: labels and number formats shared by the Carbon and
// Fleet pages.

export const CLASS_LABEL: Record<string, string> = {
  auto: 'From seats',
  car_small: 'Small car',
  car_medium: 'Medium car',
  car_large: 'Large car / SUV',
  car_average: 'Average car',
  van: 'Van (up to 3.5 t)',
  bus_small: 'Small bus (< 7.5 t)',
  bus: 'Bus (7.5-12 t)',
};

export const FUEL_LABEL: Record<string, string> = {
  petrol: 'Petrol',
  diesel: 'Diesel',
  hybrid: 'Hybrid',
  electric: 'Electric',
  unknown: 'Unknown',
};

export const classLabel = (v: string) => CLASS_LABEL[v] ?? v;
export const fuelLabel = (v: string) => FUEL_LABEL[v] ?? v;

// 0.734 -> "734 g", 9.1 -> "9.1 kg", 241.5 -> "242 kg", 1234 -> "1.23 t"
export function formatCo2(kg: number): string {
  const abs = Math.abs(kg);
  if (abs >= 1000) return `${(kg / 1000).toLocaleString('en-US', { maximumFractionDigits: 2 })} t`;
  if (abs >= 100) return `${Math.round(kg).toLocaleString('en-US')} kg`;
  if (abs >= 1) return `${kg.toFixed(1)} kg`;
  return `${Math.round(kg * 1000)} g`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthShort = (ym: string) => MONTHS[Number(ym.slice(5, 7)) - 1] ?? ym;
export const monthLong = (ym: string) => `${monthShort(ym)} ${ym.slice(0, 4)}`;
