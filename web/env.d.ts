declare module 'virtual:worker' {
    const code: string;
    export default code;
}

declare module '*.eml' {
    const text: string;
    export default text;
}
