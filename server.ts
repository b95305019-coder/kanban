import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";
import { GoogleGenAI, Type } from "@google/genai";

dotenv.config();

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // API routing FIRST
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/api/prioritize", async (req, res) => {
    const apiFromBody = req.body.apiKey ? req.body.apiKey.trim() : "";
    const apiKey = apiFromBody || process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(400).json({
        error: "目前無可用的 Gemini API 金鑰！請在上方「AI 生產力顧問」下方的自訂 API Key 欄位輸入您專屬的金鑰，或是設定 GEMINI_API_KEY 密鑰。"
      });
    }

    const ai = new GoogleGenAI({
      apiKey: apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });

    const { tasks } = req.body;
    if (!tasks || !Array.isArray(tasks) || tasks.length === 0) {
      return res.json({
        tasks: [],
        advice: "當前任務板空空如也。請加入一些任務之後，再點擊「AI 優先級分析」！"
      });
    }

    try {
      const prompt = `你是一位專業的時間管理與生產力顧問。以下是使用者目前的任務清單：
${JSON.stringify(tasks, null, 2)}

請依據「艾森豪矩陣（四象限法則）」分析這些任務的優先級，並回傳相應的建議：
1. 針對每項任務，指派一個最合適的優先級，並給出 15 字以內的極短推薦原因（reason）。
優先級（priority）限定為以下四種之一：
- "A. 重要且緊急"
- "B. 重要但不緊急"
- "C. 緊急但不重要"
- "D. 既不重要也不緊急"

2. 提供一段 100 字以內、精緻優雅的中肯總體建議（advice），指引使用者今日的專注焦點與任務推進方向。`;

      // Helper function with retry & backoff & fallback models
      const generateContentWithRetry = async (aiClient: GoogleGenAI, currentPrompt: string, attempt: number = 1): Promise<any> => {
        const modelsToTry = [
          "gemini-3.5-flash",
          "gemini-flash-latest",
          "gemini-3.1-flash-lite"
        ];
        
        // Pick the model based on attempt index
        const modelIndex = Math.min(attempt - 1, modelsToTry.length - 1);
        const selectedModel = modelsToTry[modelIndex];

        try {
          console.log(`[AI Prioritize] Attempt ${attempt} using ${selectedModel}...`);
          const response = await aiClient.models.generateContent({
            model: selectedModel,
            contents: currentPrompt,
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  tasks: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        id: { type: Type.STRING },
                        priority: {
                          type: Type.STRING,
                          description: "Must be 'A. 重要且緊急', 'B. 重要但不緊急', 'C. 緊急但不重要', or 'D. 既不重要也不緊急'"
                        },
                        reason: { type: Type.STRING, description: "15字以內的原因說明" }
                      },
                      required: ["id", "priority", "reason"]
                    }
                  },
                  advice: { type: Type.STRING, description: "100字以內的中肯總體建議" }
                },
                required: ["tasks", "advice"]
              }
            }
          });

          const resultText = response.text;
          if (!resultText) {
            throw new Error("Gemini AI API 回傳空白內容");
          }
          return JSON.parse(resultText);
        } catch (err: any) {
          console.warn(`[AI Prioritize] Attempt ${attempt} failed with model ${selectedModel}:`, err.message || err);
          
          if (attempt < 5) {
            const delay = attempt * 1200; // 1200ms, 2400ms, 3600ms, 4800ms
            console.log(`[AI Prioritize] Retrying in ${delay}ms...`);
            await new Promise(resolve => setTimeout(resolve, delay));
            return generateContentWithRetry(aiClient, currentPrompt, attempt + 1);
          }
          
          // All GenAI retries failed due to high demand/quota issues. 
          // Provide an elegant, rule-based fallback response so the tool never crashes.
          console.warn(`[AI Prioritize] All AI models failed. Using professional rule-based fallback prioritization.`);
          
          const fallbackTasks = tasks.map((t: any) => {
            let priority = "B. 重要但不緊急";
            let reason = "穩固根基，逐步推進。";
            
            const txt = t.text || "";
            if (t.column === 2) {
              priority = "D. 既不重要也不緊急";
              reason = "此任務已順利完成！";
            } else if (txt.includes("緊急") || txt.includes("立刻") || txt.includes("馬上") || txt.includes("急") || txt.includes("PRD") || txt.includes("開發") || txt.includes("測試")) {
              priority = "A. 重要且緊急";
              reason = "攸關核心時效或進度。";
            } else if (txt.includes("規劃") || txt.includes("整理") || txt.includes("記錄") || txt.includes("歸檔") || txt.includes("分析")) {
              priority = "C. 緊急但不重要";
              reason = "日常或常務工作安排。";
            }
            
            return {
              id: t.id,
              priority: priority,
              reason: reason
            };
          });

          const fallbackAdvice = "（💡 提示：目前 AI 伺服器忙碌中，已為您切換至智慧本地備份分析）建議您今日優先專注於具備時效性或核心開發性質的任務（A 象限），並為長遠目標預留規劃時間（B 象限），穩定前行。";

          return {
            tasks: fallbackTasks,
            advice: fallbackAdvice
          };
        }
      };

      const parsedData = await generateContentWithRetry(ai, prompt);
      res.json(parsedData);
    } catch (error: any) {
      console.error("Gemini Prioritization Error:", error);
      res.status(500).json({
        error: error.message || "調用 Gemini API 時發生未知錯誤，請檢查您的金鑰是否正確。"
      });
    }
  });

  app.post("/api/generate-report", async (req, res) => {
    const apiFromBody = req.body.apiKey ? req.body.apiKey.trim() : "";
    const apiKey = apiFromBody || process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(400).json({
        error: "目前無可用的 Gemini API 金鑰！請在上方「AI 生產力顧問」下方的自訂 API Key 欄位輸入您專屬的金鑰，或是設定 GEMINI_API_KEY 密鑰。"
      });
    }

    const ai = new GoogleGenAI({
      apiKey: apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });

    const { tasks, priorities } = req.body;
    if (!tasks || !Array.isArray(tasks) || tasks.length === 0) {
      return res.json({
        reportText: "### 📋 今日任務看板日報\n\n目前看板上沒有任何任務，無法生成日報。請先新增並操作一些工作項目喔！"
      });
    }

    try {
      // Structure instructions
      const prompt = `你是一位專業且溫和的專案與時間管理特助。請根據使用者目前的看板任務以及AI分析過的優先級評級，來為他們生成一份極具專業感、排版高雅且結構清晰的「工作日報（Markdown 格式）」。

任務清單：
${JSON.stringify(tasks, null, 2)}

任務優先級：
${JSON.stringify(priorities || {}, null, 2)}

【欄位對照說明】：
- column 為 0 代表「待辦事項」
- column 為 1 代表「進行中」
- column 為 2 代表「已完成」

【撰寫格式指引】：
1. 使用 Markdown 格式進行排版，段落精緻、標題雅觀，不要使用過於冗長生硬的詞彙。
2. 內容應包含：
   - **📅 今日實績成果（Done）**：列出或摘要已完成（column=2）的任務，並給予正面客觀肯定的精煉總結。
   - **🔄 現階段進度狀態（Progress & Pending）**：清晰統整進行中（column=1）與待辦中（column=0）的進展情勢，並指出需優先關注的事項。
   - **🎯 明日專注聚焦與策略建議**：依據任務權重給予一到兩個明天首要攻堅的方針或改善方針。
   - **✨ 貼心助理解析**：一句字數約 40 字內、優雅溫和且耐人尋味的職場鼓勵語。

請回傳一組 JSON 物件，格式如下：
{
  "reportText": "這裡填入完整的 Markdown 格式工作日報內容"
}`;

      const generateReportWithRetry = async (aiClient: GoogleGenAI, currentPrompt: string, attempt: number = 1): Promise<any> => {
        const modelsToTry = [
          "gemini-3.5-flash",
          "gemini-flash-latest",
          "gemini-3.1-flash-lite"
        ];
        const modelIndex = Math.min(attempt - 1, modelsToTry.length - 1);
        const selectedModel = modelsToTry[modelIndex];

        try {
          console.log(`[AI Report] Attempt ${attempt} using ${selectedModel}...`);
          const response = await aiClient.models.generateContent({
            model: selectedModel,
            contents: currentPrompt,
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  reportText: { type: Type.STRING, description: "Detailed beautifully formatted markdown report text" }
                },
                required: ["reportText"]
              }
            }
          });

          const resultText = response.text;
          if (!resultText) {
            throw new Error("Gemini AI API 回傳空白內容");
          }
          return JSON.parse(resultText);
        } catch (err: any) {
          console.warn(`[AI Report] Attempt ${attempt} failed with model ${selectedModel}:`, err.message || err);
          if (attempt < 5) {
            const delay = attempt * 1200;
            await new Promise(resolve => setTimeout(resolve, delay));
            return generateReportWithRetry(aiClient, currentPrompt, attempt + 1);
          }

          // Fallback static report builder if all Gemini options failed
          console.warn("[AI Report] All models failed. Building professional fallback report.");
          const todo = tasks.filter((t: any) => t.column === 0).map((t: any) => t.text);
          const inProgress = tasks.filter((t: any) => t.column === 1).map((t: any) => t.text);
          const done = tasks.filter((t: any) => t.column === 2).map((t: any) => t.text);

          const fallbackMD = `### 📅 今日任務看板工作日報 (本地備用模版)

> 💡 *提醒：目前 AI 服務高負載，已啟用智慧本地範本為您彙整工作要點。*

#### 📋 今日實績成果（Done）
${done.length > 0 ? done.map(t => `- [x] ${t} (已順利推進完成)`).join("\n") : "- *今天尚無卡片進入已完成欄位。明天繼續加油！*"}

#### 🔄 現階段進度狀態（Progress & Pending）
* **進行中的關鍵項目**：
${inProgress.length > 0 ? inProgress.map(t => `  - [ ] **${t}**`).join("\n") : "  - *目前無進行中的卡片。*"}
* **待辦庫存清單**：
${todo.length > 0 ? todo.map(t => `  - [ ] ${t}`).join("\n") : "  - *待辦事項已全部排定或完成！*"}

#### 🎯 明日專注聚焦與策略建議
1. 優先處理 **進行中** 的任務以利項目交付，避免多工開花。
2. 建議每日保持高價值的規律進度產出，維護專案良性循環。

#### ✨ 貼心助理寄語
*「不積跬步，無以至千里；不積小流，無以成江海。每一張移往『已完成』的卡片都是您心血的見證。」*
`;
          return { reportText: fallbackMD };
        }
      };

      const result = await generateReportWithRetry(ai, prompt);
      res.json(result);
    } catch (error: any) {
      console.error("Gemini Report Error:", error);
      res.status(500).json({
        error: error.message || "調用 Gemini API 時發生未知錯誤，請檢查您的金鑰是否正確。"
      });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
