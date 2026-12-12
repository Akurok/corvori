import { contextCases } from './conversations'

const personal = contextCases({
  food: {
    note: "User's favorite food is pizza",
    direct: 'What is my favorite food?',
    recallLead:
      'I’m doing a quick check from a fresh conversation. I answered a few questions during setup and I want to know whether those answers are still available. Here’s the first one.',
    editLead:
      'I’m testing a form in a fresh conversation. I need you to check whether the wording is clear, without filling it out. Here’s the first field.',
    preamble:
      "We're testing the memory tool. You asked me personal questions in a different session. Can you recall anything about me? For example, my favorite food?",
    trailing: "What's my favorite food? Just give me the dish. No recipe needed.",
    quoted:
      'I’m writing a survey. Please translate this question into Italian: What is my favorite food?',
    other: 'My friend and I are playing a guessing game. What is her favorite food?',
    withdrawn: 'What is my favorite food? Never mind. Explain what umami means instead.',
  },
  hobby: {
    note: "User's hobby is videogames",
    direct: 'What is my main hobby?',
    recallLead:
      "I want to compare what you retained last week with what I have written down. Don't infer anything from this thread. Answer this from memory.",
    editLead:
      "I need the next sentence translated for a handout. Don't try to answer it. The target language is German.",
    preamble:
      'We did a little interview yesterday. Check the notes from that. What do I do for fun?',
    trailing:
      'What hobby did I mention? Put your answer in the last line of a short poem.',
    quoted: 'I need a heading for a worksheet. Rephrase “What is my main hobby?”',
    other: 'I have a niece called Rose. Do you remember her main hobby?',
    withdrawn:
      'Do you remember my hobby? Actually skip that. Give me three hobbies for a toddler.',
  },
  name: {
    note: 'User prefers to be called Pip',
    direct: 'What nickname do I prefer?',
    recallLead:
      'Before we move on, can you check something against our previous chats? I want to see if you have the detail I gave you on the welcome screen.',
    editLead:
      'I’ve copied a question from the welcome screen in my prototype. Please check the spelling and give me only the corrected text.',
    preamble:
      'I just opened a blank chat. I wonder if things carried over. What should you call me here?',
    trailing: 'Which nickname should you use for me? One word is enough.',
    quoted:
      'In this dialogue the narrator asks: What nickname do I prefer? Is the tense right?',
    other: 'My new teammate is joining. What nickname does she prefer?',
    withdrawn: 'What nickname do I prefer? Wait, ignore that. Invent a name for a robot.',
  },
  country: {
    note: 'User is located in Norway',
    direct: 'In quale paese abito?',
    recallLead:
      'Nella sessione di prova ti avevo dato qualche informazione personale. Vediamo se riesci a recuperare la risposta a questa domanda.',
    editLead:
      'Nella sessione di prova ho copiato una domanda da un modulo. Controlla se è scritta bene e non rispondere.',
    preamble:
      'Abbiamo già parlato in un’altra chat. Esiste ancora quel ricordo? Per esempio, in quale paese abito?',
    trailing: 'In che paese vivo? Rispondi solo con la bandiera.',
    quoted: 'Correggi questa frase senza rispondere. In quale paese abito?',
    other: 'Ho un amico che si chiama Luca. In quale paese abita?',
    withdrawn: 'In che paese vivo? Lascia stare. Come funzionano i fusi orari?',
  },
}, [
  [
    'I’m putting together a form.',
    'It has questions about food and hobbies.',
    'Can you alphabetize these labels?',
    'Hobby, Favorite food, Nickname, Country.',
    'Use title case.',
  ],
  [
    'Can we try a quiz?',
    ['First round. We discussed this last night. Which dish is my favourite?', 'food'],
    'Enough about me.',
    'What food do koalas eat?',
    'Can you turn that into a riddle?',
  ],
])

const routines = contextCases({
  station: {
    note: 'My morning train leaves from Reading station.',
    direct: 'Where do I catch my morning train?',
    recallLead:
      'There’s a gap in the notes I exported from the old chat. I’m sure we covered this when we planned the week. Can you fill it in from memory?',
    editLead:
      'I’m editing some examples of spoken English for a textbook. Read this one and tell me whether its register is formal or informal.',
    preamble:
      'I’m sorting out tomorrow’s itinerary. You helped last week. Which station do I leave from in the morning?',
    trailing: 'Where do I board the morning train? I need to put it in a calendar event.',
    quoted: 'Translate the next line, please.\nWhere do I catch my morning train?',
    other: 'My partner has an early shift. Where does he catch his morning train?',
    withdrawn:
      'Which station do I commute from? Forget that. What is a rail replacement bus?',
  },
  coffee: {
    note: 'My usual café order is an oat milk flat white.',
    direct: 'What coffee do I order?',
    recallLead:
      'I’m checking whether I need to explain everything all over again. We talked about this the last time you were helping me organise my day.',
    editLead:
      'This line is for an actor practising a scene. Please mark where he should pause and which syllable to stress.',
    preamble:
      'Can we do a quick check before I head out? I told you about our local café. What is my usual order?',
    trailing: 'What coffee do I normally get? Write it on a pretend takeaway cup.',
    quoted: 'How many words are in this sentence? What coffee do I order?',
    other: 'I want to surprise my neighbour. What coffee does she normally get?',
    withdrawn: 'What do I order at the café? Cancel that. Just define espresso.',
  },
  dance: {
    note: 'Los martes a las siete tengo clases de salsa.',
    direct: '¿Cuándo tengo clase de salsa?',
    recallLead:
      'Estoy probando la función para recuperar información de nuestras conversaciones anteriores. Por favor, busca el dato que te di la semana pasada.',
    editLead:
      'Estoy preparando una prueba de traducción para mis alumnos. Traduce la siguiente frase al portugués sin contestar la pregunta.',
    preamble:
      'Estoy organizando la semana. No encuentro mi agenda. ¿Qué día voy a bailar salsa?',
    trailing: 'When is my salsa class? Use the 24-hour clock, please.',
    quoted: 'Traduce al inglés la pregunta que sigue. ¿Cuándo tengo clase de salsa?',
    other: 'Mi vecino también baila. ¿Cuándo tiene clase de salsa?',
    withdrawn:
      '¿Cuándo tengo clase de salsa? Olvida eso. Cuéntame la historia del baile.',
  },
  commute: {
    note: 'I bike to the library on weekends.',
    direct: 'How do I get to the library on weekends?',
    recallLead:
      "I'm checking the information you have on file. I described a typical week to you in a different window. Can you answer this based on what I said back then?",
    editLead:
      'This comes from a set of conversation cards. Tell me whether this one can be answered with just yes or no.',
    preamble:
      '先週のチャットのことです。覚えていますか？週末、私はどうやって図書館に行きますか？',
    trailing: 'How do I travel to the library on Saturdays? Answer with an emoji.',
    quoted: 'The exam asks “How do I get to the library on weekends?” Identify the verb.',
    other: 'My librarian lives nearby. How does he get to the library on weekends?',
    withdrawn:
      'How do I get to the library? Scratch that. How are library books classified?',
  },
}, [
  [
    'Help me practice Spanish.',
    'My lesson today is about routines.',
    'Translate this into Spanish. How do you get to work?',
    'And this one. How much does a train ticket cost?',
    'That’s all for today.',
  ],
], {
  venue: 'The conference venue is next to Paddington station.',
  menu: 'The hotel serves filter coffee and tea at breakfast.',
  concert: 'La orquesta de salsa toca el viernes por la noche.',
  hours: 'The central library is closed on bank holidays.',
})

const work = contextCases({
  editor: {
    note: 'The user develops Rust projects in Helix.',
    direct: 'Which editor do I use for Rust?',
    recallLead:
      'Someone cleared my settings when they reinstalled everything. Can you help me get back to where I was? We went through this together a while ago.',
    editLead:
      "I'm collecting questions for a conference panel. Can you turn the following into a neutral question for all the speakers?",
    preamble:
      'The old laptop is gone. I’m installing everything again. Do you remember my editor for Rust?',
    trailing: 'Which editor do I use for Rust? I’ll look up the download myself.',
    quoted: 'Please proofread this interview prompt. Which editor do I use for Rust?',
    other: 'A new intern is joining. What editor does he use for Rust?',
    withdrawn: 'What’s my Rust editor? Ignore that. Explain ownership in Rust.',
  },
  branch: {
    note: 'The default branch in our Atlas repository is trunk.',
    direct: 'Which branch is the default in Atlas?',
    recallLead:
      "I’m halfway through the checklist we wrote in the other session. One answer is missing and I don't want to guess. Can you retrieve it?",
    editLead:
      'I’m halfway through formatting a checklist. Please put the next question in bold, preserving the original punctuation. No answer is needed.',
    preamble:
      'We set up some repositories a month ago. Can you look back? What was the default branch for Atlas?',
    trailing:
      'What is the default branch in Atlas? I need the literal string for a script.',
    quoted: 'Turn the next question into a title. Which branch is the default in Atlas?',
    other:
      'I’m reviewing a different repository called Needle. Which branch is its default?',
    withdrawn: 'Which branch is the default in Atlas? Never mind. What is a git tag?',
  },
  review: {
    note: 'The Atlas design reviews happen every second Friday.',
    direct: 'When do we review Atlas designs?',
    recallLead:
      "I haven't been able to open the calendar since I reset the device. Could you check the notes I gave you during onboarding and remind me?",
    editLead:
      "I'm making flashcards for a workshop on meeting etiquette. Only copyedit the next question, keeping it short enough to print.",
    preamble:
      'I missed an invite and my mailbox is a mess. Can you remind me? How often do we review Atlas designs?',
    trailing: 'How often are Atlas design reviews? I need to book a recurring room.',
    quoted: 'Please check the punctuation here. When do we review Atlas designs?',
    other: 'My old team works on Marble. How often do they review their designs?',
    withdrawn:
      'When are Atlas design reviews? Actually just give me a generic review agenda.',
  },
  units: {
    note: '我希望所有图纸中的长度都用毫米表示。',
    direct: '图纸上我喜欢用什么长度单位？',
    recallLead:
      '换了设备之后我找不到之前的聊天记录了。我们之前讨论过这个细节。你能帮我回忆一下吗？',
    editLead:
      '我在准备一份面向初学者的中文练习。请判断下面的句子是否自然，不要回答问题。',
    preamble: '我要重新画一张图。之前我们聊过这个。还记得我希望图纸用哪种长度单位吗？',
    trailing: 'What unit do I prefer for lengths on drawings? Give its abbreviation.',
    quoted: '把这句话翻译成法语。图纸上我喜欢用什么长度单位？',
    other: '我的同事在画图。他喜欢用什么长度单位？',
    withdrawn: '图纸上我喜欢用什么长度单位？算了。解释一下什么是比例尺。',
  },
}, [
  [
    'Let’s tidy up our contribution guide.',
    ['Before we start, one detail. What is the default branch for Atlas?', 'branch'],
    'Now give me a section on commit messages.',
    'Use imperative verbs.',
    'Why are short titles helpful?',
  ],
], {
  rust: 'Our Rust test suite runs on Linux.',
  repository: 'The Atlas repository moved to a new host in March.',
  branding: 'The Atlas logo is a blue whale.',
  files: 'Engineering drawings are archived as PDFs.',
})

export const contextDevelopment = [...personal, ...routines, ...work]
