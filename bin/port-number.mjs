/** Whether FLUJO can be reached on it. The page, the server and the launcher ask the same. @param {string} value */
export const isPortNumber = (value) => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535;
