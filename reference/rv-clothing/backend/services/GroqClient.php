<?php
declare(strict_types=1);

/**
 * Chat-completions client for the AI assistant — mpTV-erp's GroqClient, with the
 * model and key from config. Used only when GROQ_API_KEY is set; the assistant
 * answers from its knowledge base without it.
 */
final class GroqClient
{
    private const API_URL = 'https://api.groq.com/openai/v1/chat/completions';
    private const TIMEOUT = 20;

    public static function enabled(): bool
    {
        return defined('GROQ_API_KEY') && strlen(GROQ_API_KEY) > 10 && function_exists('curl_init');
    }

    /** @param array<int,array{role:string,content:string}> $messages */
    public static function chat(array $messages, int $maxTokens = 500): string
    {
        if (!self::enabled()) throw new RuntimeException('GROQ_API_KEY is not configured.');
        $ch = curl_init(self::API_URL);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => json_encode(['model' => AI_MODEL, 'messages' => $messages, 'max_tokens' => $maxTokens, 'temperature' => 0.2]),
            CURLOPT_TIMEOUT        => self::TIMEOUT,
            CURLOPT_HTTPHEADER     => ['Content-Type: application/json', 'Authorization: Bearer ' . GROQ_API_KEY],
        ]);
        $body = curl_exec($ch);
        $errno = curl_errno($ch);
        curl_close($ch);
        if ($errno || $body === false) throw new RuntimeException('AI request failed: ' . curl_strerror($errno));
        $data = json_decode((string)$body, true);
        if (!isset($data['choices'][0]['message']['content'])) throw new RuntimeException('AI error: ' . ($data['error']['message'] ?? 'unknown'));
        return trim((string)$data['choices'][0]['message']['content']);
    }
}
