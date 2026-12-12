// The Worker shares app/src/shared/units.ts, which reads localStorage inside try blocks. A Worker has
// no localStorage, so the read throws and the code falls back; this declaration only satisfies tsc.
declare const localStorage: {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};
