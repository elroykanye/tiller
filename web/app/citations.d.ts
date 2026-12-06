declare module '@citation-js/core' {
  export class Cite {
    constructor(data:string|object[]);
    data: {title?:string;DOI?:string;author?:{literal?:string;family?:string;given?:string}[];issued?:{'date-parts'?:number[][]}}[];
  }
}
declare module '@citation-js/plugin-bibtex';
declare module '@citation-js/plugin-ris';
