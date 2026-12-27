import {
  CHOICE_ACTIONS,
  DREAM_MOODS,
  SUPPORTED_LANGUAGES,
  type ChoiceAction,
  type DreamMood,
  type StoryChoiceContract,
  type StorySceneContract,
  type SupportedLanguage,
} from "@zebraka/contracts";

const MIN_CHOICES = 2;
const MAX_CHOICES = 3;

export function isDreamMood(value: unknown): value is DreamMood {
  return typeof value === "string" && (DREAM_MOODS as ReadonlyArray<string>).includes(value);
}

export function isChoiceAction(value: unknown): value is ChoiceAction {
  return typeof value === "string" && (CHOICE_ACTIONS as ReadonlyArray<string>).includes(value);
}

export function isSupportedLanguage(value: unknown): value is SupportedLanguage {
  return (
    typeof value === "string" &&
    (SUPPORTED_LANGUAGES as ReadonlyArray<string>).includes(value)
  );
}

/**
 * Runtime validator matching Android's DreamSceneParser rules.
 * Accepts both the existing 4-field payload and extended story_id/scene_number/is_final_scene fields.
 */
export function validateScenePayload(input: unknown): StorySceneContract {
  if (typeof input !== "object" || input === null) {
    throw new Error("Scene payload must be a JSON object.");
  }

  const record = input as Record<string, unknown>;
  const sceneTitle = typeof record.scene_title === "string" ? record.scene_title.trim() : "";
  if (!sceneTitle) {
    throw new Error("Missing or blank scene_title.");
  }

  const sceneDescription =
    typeof record.scene_description === "string" ? record.scene_description.trim() : "";
  if (!sceneDescription) {
    throw new Error("Missing or blank scene_description.");
  }

  if (!isDreamMood(record.mood)) {
    throw new Error(`Invalid mood value: '${String(record.mood)}'.`);
  }

  if (!Array.isArray(record.choices)) {
    throw new Error("Missing choices array.");
  }

  const choices: StoryChoiceContract[] = [];
  for (let i = 0; i < record.choices.length; i++) {
    const item = record.choices[i];
    if (typeof item !== "object" || item === null) {
      throw new Error(`Choice at index ${i} is not an object.`);
    }
    const obj = item as Record<string, unknown>;
    const text = typeof obj.text === "string" ? obj.text.trim() : "";
    if (!text) {
      throw new Error(`Choice text at index ${i} is blank.`);
    }
    if (!isChoiceAction(obj.next_action)) {
      throw new Error(`Invalid next_action at index ${i}: '${String(obj.next_action)}'.`);
    }
    choices.push({ text, next_action: obj.next_action });
  }

  if (choices.length < MIN_CHOICES) {
    throw new Error(`Expected at least ${MIN_CHOICES} choices, received ${choices.length}.`);
  }

  const storyId =
    typeof record.story_id === "string" && record.story_id.trim().length > 0
      ? record.story_id.trim()
      : undefined;
  const sceneNumber =
    typeof record.scene_number === "number" &&
    Number.isInteger(record.scene_number) &&
    record.scene_number > 0
      ? record.scene_number
      : undefined;
  const isFinalScene =
    typeof record.is_final_scene === "boolean" ? record.is_final_scene : undefined;

  return {
    ...(storyId !== undefined ? { story_id: storyId } : {}),
    ...(sceneNumber !== undefined ? { scene_number: sceneNumber } : {}),
    scene_title: sceneTitle,
    scene_description: sceneDescription,
    mood: record.mood,
    choices: choices.slice(0, MAX_CHOICES),
    ...(isFinalScene !== undefined ? { is_final_scene: isFinalScene } : {}),
  };
}
