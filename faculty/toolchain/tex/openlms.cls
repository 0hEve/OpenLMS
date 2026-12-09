% OpenLMS house class for notes, problem sets and exams.
%
%   \documentclass{openlms}               % student copy
%   \documentclass[solutions]{openlms}    % answer key (or: openlms-doc build --solutions)
%
% One source builds both copies: `solution` environments are dropped from the
% student copy and shown in the answer key, which is stamped
% OPENLMS-PRIVATE-SOLUTIONS (footer and PDF keywords) so it is never published.
\NeedsTeXFormat{LaTeX2e}
\ProvidesClass{openlms}[2026/12/08 OpenLMS course documents]

\newif\ifopenlms@solutions
\DeclareOption{solutions}{\openlms@solutionstrue}
\DeclareOption*{\PassOptionsToClass{\CurrentOption}{article}}
\ProcessOptions\relax
\LoadClass[11pt,a4paper]{article}

\RequirePackage[margin=2.4cm,headheight=14pt]{geometry}
\RequirePackage{amsmath,amssymb,amsthm,mathtools}
\RequirePackage{graphicx,xcolor,booktabs,enumitem}
\RequirePackage{microtype}
\RequirePackage{fancyhdr}
\RequirePackage[most]{tcolorbox}
\RequirePackage{hyperref}

\definecolor{openlms}{HTML}{1F5FAD}
\hypersetup{colorlinks,linkcolor=openlms,urlcolor=openlms,citecolor=openlms}
\setlist{itemsep=2pt}
\setlength{\parindent}{0pt}
\setlength{\parskip}{0.5\baselineskip}

% \course{MATH 101 -- Linear Algebra} and \title{...} go in the running header.
\newcommand\openlms@course{}
\newcommand\course[1]{\renewcommand\openlms@course{#1}}
\newcommand\openlms@title{}
\let\openlms@settitle\title
\renewcommand\title[1]{\openlms@settitle{#1}\renewcommand\openlms@title{#1}}

\pagestyle{fancy}
\fancyhf{}
\renewcommand\headrulewidth{0.4pt}
\fancyhead[L]{\small\openlms@course}
\fancyhead[R]{\small\openlms@title}
\fancyfoot[C]{\small\thepage}

\ifopenlms@solutions
  \hypersetup{pdfkeywords={OPENLMS-PRIVATE-SOLUTIONS}}
  \fancyfoot[L]{\scriptsize\textcolor{red}{OPENLMS-PRIVATE-SOLUTIONS}}
  \fancypagestyle{plain}{\fancyhf{}\fancyfoot[C]{\small\thepage}%
    \fancyfoot[L]{\scriptsize\textcolor{red}{OPENLMS-PRIVATE-SOLUTIONS}}}
\fi

\theoremstyle{plain}
\newtheorem{theorem}{Theorem}[section]
\newtheorem{lemma}[theorem]{Lemma}
\newtheorem{proposition}[theorem]{Proposition}
\newtheorem{corollary}[theorem]{Corollary}
\theoremstyle{definition}
\newtheorem{definition}[theorem]{Definition}
\newtheorem{example}[theorem]{Example}
\theoremstyle{remark}
\newtheorem*{remark}{Remark}

% A highlighted box for the one idea a section hangs on.
\newtcolorbox{keyidea}[1][Key idea]{colback=openlms!5,colframe=openlms,fonttitle=\bfseries,title=#1}

% \begin{problem}[4] ... \end{problem}  -> "Problem 3 (4 marks)"
\newcounter{problem}
\newenvironment{problem}[1][]{%
  \refstepcounter{problem}\par\medskip
  \noindent\textbf{Problem \theproblem}\if\relax\detokenize{#1}\relax\else\ (#1 marks)\fi\quad}%
  {\par}

% Worked solutions: shown only in the answer key. The learner copy collects the
% body without typesetting it, so answers never reach its PDF or its log.
\ifopenlms@solutions
  \newtcolorbox{solution}{breakable,colback=red!3,colframe=red!50!black,fonttitle=\bfseries,title=Solution}
\else
  \NewDocumentEnvironment{solution}{+b}{}{}
\fi
