// Why a file cannot be shown, each with its own message.
export type Problem = 'encrypted' | 'damaged' | 'tooLarge' | 'gone'

export class ProblemError extends Error {
  constructor(readonly problem: Problem) {
    super(problem)
  }
}

// Anything a parser throws that is not one of ours is a file it could not read.
export const problemOf = (error: unknown): Problem => (error instanceof ProblemError ? error.problem : 'damaged')
