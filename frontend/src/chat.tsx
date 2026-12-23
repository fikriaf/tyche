// The bubble in the corner. The agent answers from the numbers on screen; it has no way to sign or send.
import { useEffect, useRef, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { ChatComposer, ChatMessage, ChatMessageBubble, ChatMessageList } from "@astryxdesign/core/Chat";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { MessageCircle, X } from "lucide-react";
import { answer, LOST, TOPICS } from "./news.ts";
import { useTreasury } from "./parts.tsx";

type Message = { from: "user" | "assistant"; text: string };
const HELLO: Message = { from: "assistant", text: "Hi, I'm a rules-based helper. I answer five fixed topics about refills, limits and your balance. No AI model is used here, and I can't move money." };

export function Chat() {
  const { state, gone } = useTreasury();
  const [isOpen, setOpen] = useState(false);
  const [messages, setMessages] = useState([HELLO]);
  const [draft, setDraft] = useState("");
  const panel = useRef<HTMLElement>(null), log = useRef<HTMLDivElement>(null), bubble = useRef<HTMLButtonElement>(null);

  function ask(question: string) {
    const text = question.trim().slice(0, 300);
    if (!text) return;
    setMessages((all) => [...all, { from: "user", text }, { from: "assistant", text: answer(text, state, gone) ?? LOST }]);
    setDraft("");
  }
  function close() {
    setOpen(false);
    bubble.current?.focus();
  }
  useEffect(() => void (isOpen && panel.current?.focus()), [isOpen]);
  useEffect(() => void log.current?.scrollTo({ top: log.current.scrollHeight }), [messages, isOpen]);

  const asked = new Set(messages.map((message) => message.text));
  const left = TOPICS.filter((topic) => !asked.has(topic.ask));
  const more = left.length ? left : TOPICS;
  return (
    <>
      {isOpen && (
        <section
          ref={panel}
          className="chat"
          role="dialog"
          aria-label="Ask the helper"
          tabIndex={-1}
          onKeyDown={(event) => event.key === "Escape" && close()}
        >
          <header>
            <VStack gap={0.5}>
              <Heading level={3} accessibilityLevel={2}>Ask the helper</Heading>
              <Text type="supporting" color="secondary">Rules-based answers from the numbers on screen. No AI model, and it can't move money or change your rules.</Text>
            </VStack>
            <IconButton label="Close chat" icon={<Icon icon={X} />} variant="ghost" size="sm" onClick={close} />
          </header>
          <div ref={log} className="log" tabIndex={0} role="region" aria-label="Messages">
            <ChatMessageList density="compact" align="top">
              {messages.map(({ from, text }, i) => (
                <ChatMessage key={i} sender={from}><ChatMessageBubble>{text}</ChatMessageBubble></ChatMessage>
              ))}
            </ChatMessageList>
            <div className="asks">
              {more.map((topic) => <Button key={topic.ask} label={topic.ask} size="sm" onClick={() => ask(topic.ask)} />)}
            </div>
          </div>
          <ChatComposer density="compact" elevation="none" placeholder="Ask about refills or limits" value={draft} onChange={setDraft} onSubmit={ask} />
        </section>
      )}
      <button
        ref={bubble}
        type="button"
        className="chat-bubble"
        aria-expanded={isOpen}
        aria-label={isOpen ? "Close chat" : "Ask the helper"}
        onClick={() => setOpen(!isOpen)}
      >
        <Icon icon={isOpen ? X : MessageCircle} size="lg" color="inherit" />
      </button>
    </>
  );
}
