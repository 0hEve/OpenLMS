import { omitUndefined, requireParam, summarizeQuiz } from "../helpers.mjs";

function formatQuizQuestionPayload(q) {
  return omitUndefined({
    question_name: q.question_name || "Question",
    question_text: q.question_text,
    question_type: q.question_type || "multiple_choice_question",
    position: q.position,
    quiz_group_id: q.quiz_group_id,
    points_possible: q.points_possible ?? 1,
    correct_comments: q.correct_comments,
    incorrect_comments: q.incorrect_comments,
    neutral_comments: q.neutral_comments,
    answers: q.answers,
  });
}

function summarizeQuestion(q) {
  if (!q) return null;
  return omitUndefined({
    id: q.id,
    quiz_id: q.quiz_id,
    position: q.position,
    question_name: q.question_name,
    question_type: q.question_type,
    question_text: q.question_text,
    points_possible: q.points_possible,
    answers: q.answers,
    correct_comments: q.correct_comments,
    incorrect_comments: q.incorrect_comments,
    neutral_comments: q.neutral_comments,
  });
}

const QUESTION_TYPE_ENUM = [
  "multiple_choice_question",
  "true_false_question",
  "short_answer_question",
  "fill_in_multiple_blanks_question",
  "multiple_answers_question",
  "multiple_dropdowns_question",
  "matching_question",
  "numerical_question",
  "essay_question",
  "file_upload_question",
  "text_only_question",
];

const ANSWER_SCHEMA = {
  type: "object",
  description:
    "Canvas quiz answer object. For multiple_choice/true_false/multiple_answers use { answer_text, answer_weight: 100 (correct) or 0 (incorrect), answer_comments }. For matching use { answer_match_left, answer_match_right }. For numerical use { numerical_answer_type: 'exact_answer'|'range_answer', answer_exact, answer_error_margin }.",
  properties: {
    answer_text: { type: "string" },
    answer_html: { type: "string" },
    answer_weight: { type: "number", description: "100 for correct, 0 for incorrect." },
    answer_comments: { type: "string" },
    blank_id: { type: "string" },
    answer_match_left: { type: "string" },
    answer_match_right: { type: "string" },
    numerical_answer_type: { type: "string" },
    answer_exact: { type: "number" },
    answer_error_margin: { type: "number" },
    answer_range_start: { type: "number" },
    answer_range_end: { type: "number" },
  },
};

const QUESTION_ITEM = {
  type: "object",
  required: ["question_text"],
  properties: {
    question_name: { type: "string" },
    question_text: { type: "string", description: "HTML question prompt." },
    question_type: { type: "string", enum: QUESTION_TYPE_ENUM },
    points_possible: { type: "number" },
    correct_comments: { type: "string" },
    incorrect_comments: { type: "string" },
    neutral_comments: { type: "string" },
    answers: { type: "array", items: ANSWER_SCHEMA },
  },
};

// Every question goes into a question group (pool), so Canvas shuffles the
// order on each attempt and draws pick_count questions per pool. With retakes,
// a pool needs twice what it draws so a retry shows different questions.
export function planPools({ questions = [], question_pools = [], allowed_attempts }) {
  const byPoints = new Map();
  for (const q of questions) {
    const points = q.points_possible ?? 1;
    byPoints.set(points, [...(byPoints.get(points) || []), q]);
  }
  const pools = [
    ...[...byPoints].map(([points, qs]) => ({ name: "Questions", points, questions: qs })),
    ...question_pools.map((p) => ({ ...p, points: p.points ?? p.questions[0]?.points_possible ?? 1 })),
  ].map((p) => ({ ...p, pick_count: p.pick_count ?? p.questions.length }));
  const retakes = allowed_attempts === -1 || allowed_attempts > 1;
  for (const p of pools) {
    if (!(p.pick_count >= 1 && p.pick_count <= p.questions.length)) {
      throw new Error(`Pool "${p.name}": pick_count must be between 1 and ${p.questions.length}.`);
    }
    if (retakes && p.questions.length < 2 * p.pick_count) {
      throw new Error(
        `Pool "${p.name}" draws ${p.pick_count} of ${p.questions.length} questions, but the quiz allows retakes. ` +
          "Give each pool at least twice the questions it draws (question_pools with pick_count), or set allowed_attempts: 1.",
      );
    }
  }
  return pools;
}

export function createQuizTools(client) {
  return [
    {
      name: "list_quizzes",
      description: "List Classic Quizzes in a course.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        required: ["course_id"],
        properties: {
          course_id: { type: "integer" },
          search_term: { type: "string" },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const quizzes = await client.paginate(
          `/courses/${courseId}/quizzes`,
          omitUndefined({ search_term: args.search_term }),
        );
        return {
          count: quizzes.length,
          quizzes: quizzes.map(summarizeQuiz),
        };
      },
    },

    {
      name: "get_quiz",
      description: "Get a Classic Quiz's details and optionally all of its questions.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        required: ["course_id", "quiz_id"],
        properties: {
          course_id: { type: "integer" },
          quiz_id: { type: "integer" },
          include_questions: { type: "boolean", description: "Default: true." },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const quizId = requireParam(args, "quiz_id");
        const quiz = await client.get(`/courses/${courseId}/quizzes/${quizId}`);
        const result = summarizeQuiz(quiz);
        if (args.include_questions !== false) {
          const questions = await client.paginate(
            `/courses/${courseId}/quizzes/${quizId}/questions`,
          );
          result.questions = questions.map(summarizeQuestion);
        }
        return result;
      },
    },

    {
      name: "create_quiz",
      description:
        "Create a Classic Quiz with its questions (and optionally attach it to a module) in one call. Answers are always shuffled and questions are reordered on each attempt. For retakes, use question_pools whose pick_count is at most half the pool. Published by default.",
      inputSchema: {
        type: "object",
        required: ["course_id", "title"],
        properties: {
          course_id: { type: "integer" },
          title: { type: "string" },
          description: { type: "string", description: "HTML instructions." },
          quiz_type: {
            type: "string",
            enum: ["practice_quiz", "assignment", "graded_survey", "survey"],
            description: "Default: 'assignment' (graded quiz).",
          },
          assignment_group_id: { type: "integer" },
          time_limit: { type: "integer", description: "Time limit in minutes." },
          show_correct_answers: { type: "boolean" },
          allowed_attempts: {
            type: "integer",
            description: "Number of attempts (-1 for unlimited, 1 for single attempt).",
          },
          scoring_policy: { type: "string", enum: ["keep_highest", "keep_latest"] },
          due_at: { type: "string", description: "ISO 8601 due date." },
          unlock_at: { type: "string" },
          lock_at: { type: "string" },
          published: { type: "boolean", description: "Publish immediately (default: true)." },
          module_id: { type: "integer", description: "Optional module ID to attach this quiz to." },
          module_position: { type: "integer" },
          questions: {
            type: "array",
            description: "Questions every attempt gets, in a shuffled order.",
            items: QUESTION_ITEM,
          },
          question_pools: {
            type: "array",
            description: "Each attempt draws pick_count questions from each pool, preferring ones the learner has seen least.",
            items: {
              type: "object",
              required: ["name", "questions"],
              properties: {
                name: { type: "string" },
                pick_count: { type: "integer", description: "Questions drawn per attempt (default: all)." },
                points: { type: "number", description: "Points per drawn question." },
                questions: { type: "array", items: QUESTION_ITEM },
              },
            },
          },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const title = requireParam(args, "title");
        const shouldPublish = args.published !== false;
        const pools = planPools(args);
        const hasQuestions = pools.length > 0;

        // Create unpublished first if adding questions so points_possible calculates cleanly before publishing
        let quiz = await client.post(`/courses/${courseId}/quizzes`, {
          quiz: omitUndefined({
            title,
            description: args.description,
            quiz_type: args.quiz_type || "assignment",
            assignment_group_id: args.assignment_group_id,
            time_limit: args.time_limit,
            shuffle_answers: !["survey", "graded_survey"].includes(args.quiz_type),
            show_correct_answers: args.show_correct_answers ?? true,
            allowed_attempts: args.allowed_attempts,
            scoring_policy: args.scoring_policy,
            due_at: args.due_at,
            unlock_at: args.unlock_at,
            lock_at: args.lock_at,
            published: hasQuestions ? false : shouldPublish,
          }),
        });

        const createdQuestions = [];
        if (hasQuestions) {
          for (const pool of pools) {
            const { quiz_groups: [group] } = await client.post(`/courses/${courseId}/quizzes/${quiz.id}/groups`, {
              quiz_groups: [{ name: pool.name, pick_count: pool.pick_count, question_points: pool.points }],
            });
            for (const q of pool.questions) {
              const created = await client.post(`/courses/${courseId}/quizzes/${quiz.id}/questions`, {
                question: formatQuizQuestionPayload({ ...q, quiz_group_id: group.id }),
              });
              createdQuestions.push(summarizeQuestion(created));
            }
          }

          if (shouldPublish) {
            quiz = await client.put(`/courses/${courseId}/quizzes/${quiz.id}`, {
              quiz: { published: true },
            });
          } else {
            quiz = await client.get(`/courses/${courseId}/quizzes/${quiz.id}`);
          }
        }

        let moduleItem = null;
        if (args.module_id) {
          moduleItem = await client.post(
            `/courses/${courseId}/modules/${args.module_id}/items`,
            {
              module_item: omitUndefined({
                type: "Quiz",
                content_id: quiz.id,
                position: args.module_position,
              }),
            },
          );
        }

        return omitUndefined({
          quiz: summarizeQuiz(quiz),
          questions: hasQuestions ? createdQuestions : undefined,
          module_item_id: moduleItem?.id,
        });
      },
    },

    {
      name: "update_quiz",
      description: "Update a Classic Quiz's settings, dates, or published state. Attempts are set when the quiz is created.",
      inputSchema: {
        type: "object",
        required: ["course_id", "quiz_id"],
        properties: {
          course_id: { type: "integer" },
          quiz_id: { type: "integer" },
          title: { type: "string" },
          description: { type: "string" },
          quiz_type: {
            type: "string",
            enum: ["practice_quiz", "assignment", "graded_survey", "survey"],
          },
          assignment_group_id: { type: "integer" },
          time_limit: { type: ["integer", "null"] },
          show_correct_answers: { type: "boolean" },
          scoring_policy: { type: "string", enum: ["keep_highest", "keep_latest"] },
          due_at: { type: ["string", "null"] },
          unlock_at: { type: ["string", "null"] },
          lock_at: { type: ["string", "null"] },
          published: { type: "boolean" },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const quizId = requireParam(args, "quiz_id");
        const updated = await client.put(`/courses/${courseId}/quizzes/${quizId}`, {
          quiz: omitUndefined({
            title: args.title,
            description: args.description,
            quiz_type: args.quiz_type,
            assignment_group_id: args.assignment_group_id,
            time_limit: args.time_limit,
            show_correct_answers: args.show_correct_answers,
            scoring_policy: args.scoring_policy,
            due_at: args.due_at,
            unlock_at: args.unlock_at,
            lock_at: args.lock_at,
            published: args.published,
          }),
        });
        return summarizeQuiz(updated);
      },
    },

    {
      name: "delete_quiz",
      description: "Delete a Classic Quiz from a course.",
      annotations: { destructiveHint: true },
      inputSchema: {
        type: "object",
        required: ["course_id", "quiz_id"],
        properties: {
          course_id: { type: "integer" },
          quiz_id: { type: "integer" },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const quizId = requireParam(args, "quiz_id");
        await client.delete(`/courses/${courseId}/quizzes/${quizId}`);
        return { deleted: true, quiz_id: quizId };
      },
    },

    {
      name: "list_quiz_questions",
      description: "List all questions in a Classic Quiz.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        required: ["course_id", "quiz_id"],
        properties: {
          course_id: { type: "integer" },
          quiz_id: { type: "integer" },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const quizId = requireParam(args, "quiz_id");
        const questions = await client.paginate(
          `/courses/${courseId}/quizzes/${quizId}/questions`,
        );
        return {
          count: questions.length,
          questions: questions.map(summarizeQuestion),
        };
      },
    },

    {
      name: "create_quiz_question",
      description: "Add a question to an existing Classic Quiz.",
      inputSchema: {
        type: "object",
        required: ["course_id", "quiz_id", "question_text"],
        properties: {
          course_id: { type: "integer" },
          quiz_id: { type: "integer" },
          question_name: { type: "string" },
          question_text: { type: "string", description: "HTML question prompt." },
          question_type: { type: "string", enum: QUESTION_TYPE_ENUM },
          position: { type: "integer" },
          points_possible: { type: "number" },
          correct_comments: { type: "string" },
          incorrect_comments: { type: "string" },
          neutral_comments: { type: "string" },
          answers: { type: "array", items: ANSWER_SCHEMA },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const quizId = requireParam(args, "quiz_id");
        requireParam(args, "question_text");
        const created = await client.post(
          `/courses/${courseId}/quizzes/${quizId}/questions`,
          { question: formatQuizQuestionPayload(args) },
        );
        return summarizeQuestion(created);
      },
    },

    {
      name: "update_quiz_question",
      description: "Update an existing question in a Classic Quiz.",
      inputSchema: {
        type: "object",
        required: ["course_id", "quiz_id", "question_id"],
        properties: {
          course_id: { type: "integer" },
          quiz_id: { type: "integer" },
          question_id: { type: "integer" },
          question_name: { type: "string" },
          question_text: { type: "string" },
          question_type: { type: "string", enum: QUESTION_TYPE_ENUM },
          position: { type: "integer" },
          points_possible: { type: "number" },
          correct_comments: { type: "string" },
          incorrect_comments: { type: "string" },
          neutral_comments: { type: "string" },
          answers: { type: "array", items: ANSWER_SCHEMA },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const quizId = requireParam(args, "quiz_id");
        const questionId = requireParam(args, "question_id");
        const updated = await client.put(
          `/courses/${courseId}/quizzes/${quizId}/questions/${questionId}`,
          {
            question: omitUndefined({
              question_name: args.question_name,
              question_text: args.question_text,
              question_type: args.question_type,
              position: args.position,
              points_possible: args.points_possible,
              correct_comments: args.correct_comments,
              incorrect_comments: args.incorrect_comments,
              neutral_comments: args.neutral_comments,
              answers: args.answers,
            }),
          },
        );
        return summarizeQuestion(updated);
      },
    },

    {
      name: "delete_quiz_question",
      description: "Delete a question from a Classic Quiz.",
      annotations: { destructiveHint: true },
      inputSchema: {
        type: "object",
        required: ["course_id", "quiz_id", "question_id"],
        properties: {
          course_id: { type: "integer" },
          quiz_id: { type: "integer" },
          question_id: { type: "integer" },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const quizId = requireParam(args, "quiz_id");
        const questionId = requireParam(args, "question_id");
        await client.delete(
          `/courses/${courseId}/quizzes/${quizId}/questions/${questionId}`,
        );
        return { deleted: true, question_id: questionId };
      },
    },

    {
      name: "list_quiz_submissions",
      description: "List student quiz attempts and scores for a Classic Quiz.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        required: ["course_id", "quiz_id"],
        properties: {
          course_id: { type: "integer" },
          quiz_id: { type: "integer" },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const quizId = requireParam(args, "quiz_id");
        const res = await client.get(
          `/courses/${courseId}/quizzes/${quizId}/submissions`,
          { include: ["submission", "user"] },
        );
        return {
          quiz_submissions: res?.quiz_submissions || [],
        };
      },
    },
  ];
}
