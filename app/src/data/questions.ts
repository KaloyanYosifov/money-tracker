import { useEffect, useState } from "react";

export interface Question {
  title: string;
  /** What the action does. */
  text: string;
  actionLabel: string;
}

export interface OpenQuestion extends Question {
  answer: (yes: boolean) => void;
}

type Host = (question: OpenQuestion | null) => void;

const hosts: Host[] = [];
let open: OpenQuestion | null = null;

/** True while a question waits for its answer. The keyboard shortcuts of the page below do nothing then. */
export function isQuestionOpen(): boolean {
  return open !== null;
}

/** Shows the question in the topmost host. A second question answers the first one with no. */
export function ask(question: Question): Promise<boolean> {
  open?.answer(false);
  const host = hosts.at(-1);
  if (!host) return Promise.resolve(false);
  return new Promise((resolve) => {
    const current: OpenQuestion = {
      ...question,
      answer: (yes) => {
        if (open !== current) return;
        open = null;
        host(null);
        resolve(yes);
      },
    };
    open = current;
    host(current);
  });
}

/**
 * The question for this host, or null. iOS shows a dialog only above the screen that holds it, so
 * each form has its own host. base is the host of the pages, below all others.
 */
export function useQuestionHost(base = false): OpenQuestion | null {
  const [question, setQuestion] = useState<OpenQuestion | null>(null);
  useEffect(() => {
    const host: Host = setQuestion;
    if (base) hosts.unshift(host);
    else hosts.push(host);
    return () => {
      if (hosts.at(-1) === host) open?.answer(false);
      hosts.splice(hosts.indexOf(host), 1);
    };
  }, [base]);
  return question;
}
